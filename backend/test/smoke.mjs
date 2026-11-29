// Teste de ponta a ponta contra a stack do docker compose (API, MySQL, MinIO,
// VLM stub e ViaCEP de verdade). Chama todas as rotas e confere os códigos.
//
// Usa a VLM de teste, que dá resultado previsível e não precisa de API key:
//   VLM_URL=http://vlm-stub:8000 docker compose up -d --build
//   node test/smoke.mjs            (ou: pnpm smoke)
//
// API_URL muda o alvo (padrão http://localhost:3000). Cada execução cria dados
// novos (usuário, ocorrências), então pode rodar quantas vezes quiser.

const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const GESTOR = { cpf: '52998224725', senha: 'gestor@2026' };
const CIDADAO_DEMO = { cpf: '11144477735', senha: 'cidadao@2026' };
// Área que cobre os dados de exemplo em Cotia/SP.
const AREA = 'minLat=-23.63&minLng=-46.96&maxLat=-23.59&maxLng=-46.90';

let passed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? ` → ${detail}` : ''}`);
  }
}

async function call(method, path, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  const res = await fetch(`${API}${path}`, { method, headers, body });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

const expectStatus = (name, res, status) =>
  check(`${name} → ${status}`, res.status === status, `veio ${res.status} ${JSON.stringify(res.data)?.slice(0, 200)}`);

// ---------- imagens de teste ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** PNG 1×1 válido com o rótulo que o VLM stub deve devolver. */
function pngWithLabel(label) {
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const idat = Buffer.from('789c63f8cfc0f01f0005fe02fe', 'hex');
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from(`Comment\0LABEL=${label}\n`, 'latin1')),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function problemForm({ label = 'pothole', cep = '06700000', idTipoOcorr = 2, lat = -23.6036, lng = -46.9196, file }) {
  const form = new FormData();
  const bytes = file ?? pngWithLabel(label);
  form.append('imagem', new Blob([bytes], { type: 'image/png' }), 'foto.png');
  form.append('latitude', String(lat));
  form.append('longitude', String(lng));
  form.append('cep', cep);
  form.append('idTipoOcorr', String(idTipoOcorr));
  form.append('descricao', 'Teste automático');
  return form;
}

function randomCpf() {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const len of [9, 10]) {
    let s = 0;
    for (let i = 0; i < len; i++) s += d[i] * (len + 1 - i);
    d.push(((s * 10) % 11) % 10);
  }
  return d.join('');
}

const jwtPayload = (token) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

// ---------- roteiro ----------
async function main() {
  console.log(`Smoke test em ${API}\n`);

  console.log('Saúde e tipos');
  expectStatus('GET /health', await call('GET', '/health'), 200);
  const tipos = await call('GET', '/tipos-ocorrencia');
  expectStatus('GET /tipos-ocorrencia', tipos, 200);
  check('11 tipos, incluindo esgoto a céu aberto', tipos.data?.length === 11 && tipos.data.some((t) => t.descricao === 'Esgoto a céu aberto'), JSON.stringify(tipos.data?.map((t) => t.descricao)));
  const idEsgoto = tipos.data?.find((t) => t.descricao === 'Esgoto a céu aberto')?.id;

  console.log('\nCadastro e login');
  const cpf = randomCpf();
  const novo = { nome: 'Pessoa Teste', cpf, senha: 'senhaForte123', cep: '06700000', numeroCasa: '10', sexo: 'O' };
  const cad = await call('POST', '/users', { json: novo });
  expectStatus('POST /users', cad, 201);
  const idNovo = cad.data?.id;
  expectStatus('POST /users CPF repetido', await call('POST', '/users', { json: novo }), 409);
  expectStatus('POST /users inválido', await call('POST', '/users', { json: { nome: 'x', cpf: '11111111111' } }), 400);

  const login = await call('POST', '/auth/login', { json: { cpf, senha: novo.senha } });
  expectStatus('POST /auth/login cidadão', login, 200);
  const tCidadao = login.data?.accessToken;
  check('token do cidadão leva papel CIDADAO', tCidadao && jwtPayload(tCidadao).papel === 'CIDADAO');
  expectStatus('POST /auth/login senha errada', await call('POST', '/auth/login', { json: { cpf, senha: 'errada123' } }), 401);
  const lg = await call('POST', '/auth/login', { json: GESTOR });
  expectStatus('POST /auth/login gestor', lg, 200);
  const tGestor = lg.data?.accessToken;
  check('token do gestor leva papel GESTOR', tGestor && jwtPayload(tGestor).papel === 'GESTOR');
  const idGestor = tGestor ? Number(jwtPayload(tGestor).sub) : 0;

  console.log('\nEnvio de ocorrência');
  expectStatus('POST /problems sem token', await call('POST', '/problems', { form: problemForm({}) }), 401);
  const ok = await call('POST', '/problems', { token: tCidadao, form: problemForm({ label: 'pothole' }) });
  expectStatus('POST /problems aprovada', ok, 201);
  check('ordem de serviço aberta na criação', ok.data?.ordemServico?.status === 'aberta');
  check('IA classificou como buraco (2)', ok.data?.idTipoSugerido === 2 && ok.data?.rotuloIa === 'pothole');
  const idOk = ok.data?.id;
  if (ok.data?.imagemUrl) {
    const foto = await fetch(ok.data.imagemUrl);
    check('foto salva no MinIO abre pela URL assinada', foto.status === 200, `veio ${foto.status}`);
  } else {
    check('foto salva no MinIO abre pela URL assinada', false, 'sem imagemUrl');
  }

  const rej = await call('POST', '/problems', { token: tCidadao, form: problemForm({ label: 'not_a_problem' }) });
  expectStatus('POST /problems recusada pela IA', rej, 422);
  check('422 traz o rótulo da IA', rej.data?.rotuloIa === 'not_a_problem');
  const idRej = rej.data?.id;

  expectStatus('POST /problems arquivo não é imagem', await call('POST', '/problems', { token: tCidadao, form: problemForm({ file: Buffer.from('isto não é uma imagem') }) }), 415);
  expectStatus('POST /problems tipo inexistente', await call('POST', '/problems', { token: tCidadao, form: problemForm({ idTipoOcorr: 999 }) }), 400);

  const sewer = await call('POST', '/problems', { token: tCidadao, form: problemForm({ label: 'open_sewage', cep: '01001000', idTipoOcorr: idEsgoto, lat: -23.5503, lng: -46.6340 }) });
  expectStatus('POST /problems com CEP fora do banco (ViaCEP)', sewer, 201);
  check('tipo sugerido = esgoto a céu aberto', sewer.data?.idTipoSugerido === idEsgoto);
  const idSewer = sewer.data?.id;
  expectStatus('POST /problems CEP inexistente', await call('POST', '/problems', { token: tCidadao, form: problemForm({ cep: '99999999' }) }), 400);

  console.log('\nDetalhe da ocorrência');
  const det = await call('GET', `/problems/${idSewer}`, { token: tCidadao });
  expectStatus('GET /problems/:id', det, 200);
  check('endereço completado pelo ViaCEP (bairro Sé, São Paulo)', det.data?.endereco?.bairro === 'Sé' && det.data?.endereco?.cidade === 'São Paulo', JSON.stringify(det.data?.endereco));
  check('coordenadas gravadas', Math.abs(det.data?.latitude - -23.5503) < 1e-6 && Math.abs(det.data?.longitude - -46.634) < 1e-6);
  expectStatus('GET /problems/abc', await call('GET', '/problems/abc', { token: tCidadao }), 400);
  expectStatus('GET /problems/999999', await call('GET', '/problems/999999', { token: tCidadao }), 404);

  console.log('\nOrdem de serviço (só gestor)');
  const st = (id, token, status, observacao) => call('PATCH', `/problems/${id}/status`, { token, json: { status, ...(observacao ? { observacao } : {}) } });
  expectStatus('PATCH status por cidadão', await st(idOk, tCidadao, 'em_andamento'), 403);
  expectStatus('PATCH aberta → concluida (pula etapa)', await st(idOk, tGestor, 'concluida'), 409);
  const s1 = await st(idOk, tGestor, 'em_andamento', 'Equipe a caminho');
  expectStatus('PATCH aberta → em_andamento', s1, 200);
  check('histórico registra o gestor', s1.data?.alteradoPor === idGestor);
  expectStatus('PATCH em_andamento → concluida', await st(idOk, tGestor, 'concluida'), 200);
  expectStatus('PATCH concluida → cancelada (final)', await st(idOk, tGestor, 'cancelada'), 409);
  expectStatus('PATCH status inválido', await st(idOk, tGestor, 'resolvido'), 400);
  expectStatus('PATCH ocorrência recusada (sem OS)', await st(idRej, tGestor, 'cancelada'), 409);
  expectStatus('PATCH ocorrência inexistente', await st(999999, tGestor, 'cancelada'), 404);
  expectStatus('PATCH aberta → cancelada', await st(idSewer, tGestor, 'cancelada', 'Duplicada'), 200);

  const hist = await call('GET', `/problems/${idOk}/historico`, { token: tCidadao });
  expectStatus('GET /problems/:id/historico', hist, 200);
  check('histórico: aberta → em_andamento → concluida', JSON.stringify(hist.data?.map((h) => h.statusNovo)) === '["aberta","em_andamento","concluida"]', JSON.stringify(hist.data?.map((h) => h.statusNovo)));
  expectStatus('GET /problems/999999/historico', await call('GET', '/problems/999999/historico', { token: tCidadao }), 404);

  console.log('\nPapéis');
  const papel = (id, token, p) => call('PATCH', `/users/${id}/papel`, { token, json: { papel: p } });
  expectStatus('PATCH /users/:id/papel por cidadão', await papel(idNovo, tCidadao, 'GESTOR'), 403);
  expectStatus('PATCH /users/:id/papel gestor rebaixa a si mesmo', await papel(idGestor, tGestor, 'CIDADAO'), 409);
  expectStatus('PATCH /users/:id/papel usuário inexistente', await papel(999999, tGestor, 'GESTOR'), 404);
  expectStatus('PATCH /users/:id/papel promove cidadão', await papel(idNovo, tGestor, 'GESTOR'), 200);
  const relogin = await call('POST', '/auth/login', { json: { cpf, senha: novo.senha } });
  const tPromovido = relogin.data?.accessToken;
  check('novo papel vale no próximo login', tPromovido && jwtPayload(tPromovido).papel === 'GESTOR');
  const extra = await call('POST', '/problems', { token: tCidadao, form: problemForm({}) });
  expectStatus('gestor promovido conduz a OS', await st(extra.data?.id, tPromovido, 'em_andamento'), 200);
  expectStatus('PATCH /users/:id/papel rebaixa de volta', await papel(idNovo, tGestor, 'CIDADAO'), 200);

  console.log('\nMapa');
  expectStatus('GET /mapa/pontos sem token', await call('GET', `/mapa/pontos?${AREA}`), 401);
  const pts = await call('GET', `/mapa/pontos?${AREA}`, { token: tCidadao });
  expectStatus('GET /mapa/pontos', pts, 200);
  check('pinos só de imagens aprovadas, dentro da área', Array.isArray(pts.data) && pts.data.length >= 24 && !pts.data.some((p) => p.id === idRej || p.id === idSewer), `${pts.data?.length} pinos`);
  expectStatus('GET /mapa/pontos área invertida', await call('GET', '/mapa/pontos?minLat=-23.5&minLng=-46.9&maxLat=-23.6&maxLng=-46.8', { token: tCidadao }), 400);
  expectStatus('GET /mapa/pontos área grande demais', await call('GET', '/mapa/pontos?minLat=-25&minLng=-48&maxLat=-22&maxLng=-45', { token: tCidadao }), 400);

  const misto = await call('GET', `/mapa/clusters?${AREA}`, { token: tCidadao });
  expectStatus('GET /mapa/clusters (misto, raio padrão)', misto, 200);
  check('padrão raio 300 m e mínimo 3', misto.data?.raio === 300 && misto.data?.minimo === 3);
  const esquina = misto.data?.clusters?.find((c) => c.ocorrencias.includes(111));
  check('misto: esquina com 4 tipos diferentes num grupo só', esquina && esquina.porTipo.length >= 4, JSON.stringify(esquina?.porTipo));

  const porTipo = await call('GET', `/mapa/clusters?${AREA}&modo=tipo`, { token: tCidadao });
  expectStatus('GET /mapa/clusters?modo=tipo', porTipo, 200);
  const cs = porTipo.data?.clusters ?? [];
  check('modo tipo nunca mistura tipos', cs.length > 0 && cs.every((c) => c.porTipo.length === 1));
  const buracos = cs.find((c) => c.ocorrencias.includes(101));
  const lixo = cs.find((c) => c.ocorrencias.includes(107));
  check('buracos: 5+ pessoas diferentes', buracos?.pessoas >= 5, JSON.stringify(buracos && { pessoas: buracos.pessoas, quantidade: buracos.quantidade }));
  check('lixo: 4 relatos de 1 pessoa contam prioridade por 1 pessoa', lixo?.pessoas === 1 && lixo?.quantidade === 4, JSON.stringify(lixo && { pessoas: lixo.pessoas, quantidade: lixo.quantidade }));
  check('buracos à frente do lixo na prioridade', buracos && lixo && buracos.prioridade < lixo.prioridade);

  const raioPequeno = await call('GET', `/mapa/clusters?${AREA}&raio=50&minimo=10`, { token: tCidadao });
  expectStatus('GET /mapa/clusters raio 50 m mínimo 10', raioPequeno, 200);
  check('raio pequeno e mínimo alto: ninguém se agrupa', raioPequeno.data?.clusters?.length === 0 && raioPequeno.data?.isolados?.length >= 24);
  expectStatus('GET /mapa/clusters raio 49 m', await call('GET', `/mapa/clusters?${AREA}&raio=49`, { token: tCidadao }), 400);
  expectStatus('GET /mapa/clusters raio 5001 m', await call('GET', `/mapa/clusters?${AREA}&raio=5001`, { token: tCidadao }), 400);
  expectStatus('GET /mapa/clusters modo inválido', await call('GET', `/mapa/clusters?${AREA}&modo=bairro`, { token: tCidadao }), 400);

  const bairros = await call('GET', '/mapa/bairros', { token: tCidadao });
  expectStatus('GET /mapa/bairros', bairros, 200);
  const vilaNova = bairros.data?.find((b) => b.bairro === 'Vila Nova');
  check('Vila Nova: 4 tipos diferentes na contagem', vilaNova && vilaNova.porTipo.length >= 4, JSON.stringify(vilaNova));
  const acacias = bairros.data?.find((b) => b.bairro === 'Jardim das Acácias');
  check('Jardim das Acácias: buracos contados por tipo', acacias?.porTipo.some((t) => t.idTipoOcorr === 2 && t.quantidade >= 6));
  const bairrosArea = await call('GET', `/mapa/bairros?${AREA}`, { token: tCidadao });
  expectStatus('GET /mapa/bairros com área', bairrosArea, 200);
  check('área de Cotia não traz a Sé de São Paulo', !bairrosArea.data?.some((b) => b.bairro === 'Sé'));
  expectStatus('GET /mapa/bairros com área incompleta', await call('GET', '/mapa/bairros?minLat=-23.6', { token: tCidadao }), 400);

  console.log(`\n${passed} verificações ok, ${failures.length} falharam`);
  if (failures.length) {
    console.log(failures.map((f) => `  - ${f}`).join('\n'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
