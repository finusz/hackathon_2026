# Problemas Urbanos — API (NestJS)

O cidadão fotografa um problema de rua; uma IA (Moondream) olha a foto e classifica a
ocorrência; o gestor público acompanha tudo no mapa, vê onde os problemas se
concentram e quantas pessoas cada um afeta, e conduz a ordem de serviço até a conclusão.

- **NestJS 11**, MySQL **sem ORM** (`mysql2/promise`, SQL parametrizado nos repositories)
- Banco da equipe `hackathon_fatec` (`specs/hackathon_fatec.sql`) + scripts só aditivos em `db/`
- **MinIO** para as fotos (ficam salvas localmente no volume do Docker; o banco guarda a chave)
- **VLM** do Felipe (`vlm/`, FastAPI + Moondream na nuvem): recebe a URL da foto e escolhe um rótulo; o backend liga o rótulo ao tipo (`rotulos_vlm`)
- **ViaCEP** completa rua, bairro, cidade e UF quando o CEP é novo
- **JWT** + `bcrypt`, papéis `CIDADAO` e `GESTOR`, Swagger em `/docs`

## Subindo tudo com Docker

```bash
docker compose up -d --build
```

| Serviço | Endereço | Observação |
|---|---|---|
| API | http://localhost:3000/docs | Swagger |
| MinIO | http://localhost:9001 | console, `minioadmin` / `minioadmin` |
| MySQL | `localhost:3306` | `app` / `app`, banco `hackathon_fatec` |
| VLM (Moondream) | http://localhost:8000 | precisa da API key em `vlm/.env` |
| VLM stub | http://localhost:8001 | VLM de teste, sem API key |

Na primeira subida o MySQL importa, em ordem: o banco da equipe, `db/001_ajustes_backend.sql`,
`db/002_gestor_historico_esgoto.sql`, `db/003_seed_demo.sql` e `db/004_rotulos_vlm.sql`. Para recomeçar do zero:

```bash
docker compose down -v && docker compose up -d --build
```

> O MinIO não publica mais imagens Docker nem binários (o projeto open source foi arquivado).
> `minio/Dockerfile` compila a mesma versão que o projeto já usava a partir do código-fonte
> oficial. A primeira compilação leva alguns minutos.

### Credenciais de demonstração

| Quem | CPF | Senha |
|---|---|---|
| Gestor | `529.982.247-25` | `gestor@2026` |
| Cidadãos de exemplo (`db/003`) | `111.444.777-35`, `123.456.789-09`, `987.654.321-00`, `246.813.579-28`, `135.792.468-28` | `cidadao@2026` |

Os usuários do banco da equipe (`10000000001`…) não têm senha e não fazem login.

### IA de imagem (Moondream)

Antes de subir, crie `vlm/.env` com a chave (o arquivo não vai para o git):

```bash
cp vlm/.env.example vlm/.env   # e preencha MOONDREAM_API_KEY
docker compose up -d --build
```

No envio, a API grava a foto no MinIO e manda para a VLM uma URL interna
(`http://minio:9000/...`) e a lista de rótulos de `rotulos_vlm`. A VLM responde
`{ label, confidence, is_problem }`: `is_problem` falso (rótulo `not_a_problem` ou confiança
abaixo de 0,4) recusa a ocorrência com `422`.

| Rótulo | Tipo |
|---|---|
| `broken_streetlight` | Poste apagado |
| `pothole` | Buraco na via |
| `garbage_accumulation` | Lixo acumulado |
| `water_leak` | Vazamento de água |
| `broken_traffic_light` | Semáforo com defeito |
| `fallen_branch` | Galho caído |
| `clogged_drain` | Bueiro entupido |
| `dangerous_tree`, `dangerous_branch` | Árvore em risco |
| `damaged_sidewalk` | Calçada danificada |
| `construction_debris` | Entulho em via pública |
| `open_sewage` | Esgoto a céu aberto |

`flooding`, `exposed_wiring` e `abandoned_vehicle` existem na VLM, mas não têm tipo no banco e
não são enviados. Para usá-los, crie o tipo e acrescente a linha em `rotulos_vlm`.

**Sem API key:** a VLM de teste (`vlm-stub/`) responde no mesmo contrato, com rótulo previsível
(`LABEL=<rotulo>` gravado no arquivo ou `VLM_STUB_LABEL`, padrão `pothole`):

```bash
VLM_URL=http://vlm-stub:8000 docker compose up -d
```

### Dados de demonstração (`db/003_seed_demo.sql`)

14 ocorrências em Cotia/SP montadas para mostrar o mapa:

- 6 buracos na mesma rua relatados por **5 pessoas** → prioridade alta no modo por tipo;
- 4 relatos de lixo da **mesma pessoa** → prioridade 1 pessoa, fica atrás;
- uma esquina com 4 problemas de tipos diferentes → aparece junta no modo misto.

## Rotas

| Método | Rota | Auth | Descrição |
|---|---|---|---|
| `GET` | `/health` | — | `{"status":"ok"}` |
| `POST` | `/users` | — | Cadastro (`201`, `400`, `409`) |
| `POST` | `/auth/login` | — | CPF + senha → `accessToken` com o papel (`200`, `400`, `401`) |
| `PATCH` | `/users/:id/papel` | Gestor | Promove ou rebaixa; ninguém rebaixa a si mesmo (`200`, `403`, `404`, `409`). Vale no próximo login |
| `GET` | `/tipos-ocorrencia` | — | 11 tipos com o departamento responsável |
| `POST` | `/problems` | Bearer | Multipart `imagem`, `latitude`, `longitude`, `cep`, `idTipoOcorr`, `descricao?` (`201`, `400`, `401`, `413`, `415`, `422`, `503`) |
| `GET` | `/problems/:id` | Bearer | Detalhe com endereço completo, ordem de serviço e URL da foto |
| `PATCH` | `/problems/:id/status` | Gestor | Muda a ordem de serviço (`200`, `400`, `403`, `404`, `409`) |
| `GET` | `/problems/:id/historico` | Bearer | Histórico da ordem de serviço |
| `GET` | `/mapa/pontos` | Bearer | Pinos da área visível (`minLat`, `minLng`, `maxLat`, `maxLng`, `idTipoOcorr?`) |
| `GET` | `/mapa/clusters` | Bearer | Agrupamento por raio na área visível (`raio`, `minimo`, `modo`) |
| `GET` | `/mapa/bairros` | Bearer | Contagem por bairro e por tipo (área opcional) |

### Envio de ocorrência

1. Confere o tipo e completa o endereço pelo CEP (`localidades`; se faltar o bairro, ViaCEP).
   CEP inexistente `400`; ViaCEP fora do ar `503`.
2. Grava a foto no MinIO e a VLM classifica (rótulo + confiança). Se a VLM falhar, a foto é apagada.
3. Aprovada: grava a ocorrência com as coordenadas, abre a ordem de serviço
   (`aberta`) e registra o histórico. Recusada: `422` com a legenda; a foto fica guardada como
   `rejeitada` para auditoria, sem ordem de serviço e fora do mapa.

### Ordem de serviço

```
aberta ──► em_andamento ──► concluida
   │             │
   └──────┬──────┘
          ▼
      cancelada
```

`concluida` e `cancelada` são finais. Só gestor muda; cada mudança grava
`ordem_servico_historico` com quem, quando e observação, numa transação com `SELECT … FOR UPDATE`.

### Mapa

- **Pinos:** uma ocorrência aprovada por pino, só dentro do retângulo pedido (lado máx. 0,5°).
- **Clusters por raio (DBSCAN):** as coordenadas são projetadas num plano em metros; cada ponto
  estende um círculo de `raio` metros e conta os vizinhos; com pelo menos `minimo`, vira núcleo
  e puxa os vizinhos para o grupo. Pontos sem vizinhos suficientes voltam em `isolados`.
  `raio` 50–5000 (padrão 300), `minimo` 2–50 (padrão 3).
  - `modo=misto` (padrão): todos os tipos juntos, para achar locais com vários problemas.
  - `modo=tipo`: só o mesmo tipo se agrupa; `prioridade` ordena pelo número de **pessoas
    diferentes** que relataram (uma pessoa reenviando não infla), empate pelo total de relatos.
- **Bairros:** contagem por bairro do endereço, com quebra por tipo e o centro médio.

## Rodando sem Docker

```bash
pnpm install
cp .env.example .env          # ajuste DB_*, JWT_SECRET e VLM_URL
pnpm start:dev                # http://localhost:3000/docs
```

```bash
mysql -u root -p < specs/hackathon_fatec.sql
mysql -u root -p hackathon_fatec < db/001_ajustes_backend.sql
mysql -u root -p hackathon_fatec < db/002_gestor_historico_esgoto.sql
mysql -u root -p hackathon_fatec < db/003_seed_demo.sql   # opcional
```

## Estrutura

```
src/
├── config/           validação das variáveis de ambiente
├── database/         pool mysql2, query/execute/transaction
├── common/           enums (status, papel), @CurrentUser, validador de CPF
├── localidades/      endereço pelo CEP (localidades + ViaCEP)
├── tipos-ocorrencia/ GET /tipos-ocorrencia
├── users/            POST /users, PATCH /users/:id/papel
├── auth/             POST /auth/login, JwtAuthGuard, RolesGuard, @Roles
├── storage/          wrapper do MinIO (upload, delete, URL assinada)
├── vision/           cliente HTTP da VLM + rótulos → tipos
├── problems/         envio, detalhe, ordem de serviço e histórico
└── mapa/             pinos, DBSCAN (clusters) e contagem por bairro
db/                   scripts aditivos sobre o banco da equipe
minio/                Dockerfile do MinIO compilado do código-fonte
vlm/                  VLM do Felipe (FastAPI + Moondream)
vlm-stub/             VLM de teste
```

## Testes

```bash
pnpm test        # unitários (VLM, DBSCAN, clusters, ordem de serviço, ViaCEP, papéis)
pnpm test:e2e    # smoke test sem infraestrutura (MinIO mockado)
pnpm smoke       # ponta a ponta contra o docker compose (subido com VLM_URL=http://vlm-stub:8000)
```
