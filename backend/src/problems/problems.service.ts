import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { StatusImagem, StatusOrdem } from '../common/enums/status.enum';
import { DatabaseService } from '../database/database.service';
import { LocalidadesRepository } from '../localidades/localidades.repository';
import { LocalidadesService } from '../localidades/localidades.service';
import { StorageService } from '../storage/storage.service';
import { TiposOcorrenciaRepository } from '../tipos-ocorrencia/tipos-ocorrencia.repository';
import { Classificacao, VisionService } from '../vision/vision.service';
import { CreateProblemDto } from './dto/create-problem.dto';
import { ProblemDetailDto } from './dto/problem-detail.dto';
import {
  ProblemRejectedDto,
  ProblemResponseDto,
} from './dto/problem-response.dto';
import { HistoricoDto, UpdateStatusDto } from './dto/update-status.dto';
import { ValidatedImage } from './pipes/image-file.pipe';
import { HistoricoRow, ProblemsRepository } from './problems.repository';
import { canTransition } from './status-transitions';

const ER_NO_REFERENCED_ROW_2 = 'ER_NO_REFERENCED_ROW_2';

@Injectable()
export class ProblemsService {
  private readonly logger = new Logger(ProblemsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly problems: ProblemsRepository,
    private readonly localidades: LocalidadesRepository,
    private readonly enderecos: LocalidadesService,
    private readonly tipos: TiposOcorrenciaRepository,
    private readonly storage: StorageService,
    private readonly vision: VisionService,
  ) {}

  /**
   * Fluxo síncrono:
   *  1. confere o tipo escolhido e completa o endereço pelo CEP (ViaCEP);
   *  2. sobe a imagem no MinIO (aprovada ou rejeitada, ambas ficam guardadas);
   *  3. a VLM baixa a imagem por uma URL interna e escolhe um rótulo de
   *     `rotulos_vlm` (ou not_a_problem); se a VLM falhar, remove a imagem;
   *  4. transação: localidade → imagem → ocorrência → ordem de serviço
   *     (esta só quando aprovada);
   *  5. se a transação falhar, remove o objeto do MinIO;
   *  6. aprovada → 201; rejeitada → 422 (já gravada para auditoria).
   */
  async create(
    idUsuario: number,
    dto: CreateProblemDto,
    image: ValidatedImage,
  ): Promise<ProblemResponseDto> {
    // 1) Valida o tipo antes de gastar uma chamada à VLM.
    if (!(await this.tipos.findById(dto.idTipoOcorr))) {
      throw new BadRequestException('idTipoOcorr inexistente');
    }
    const endereco = await this.enderecos.resolve(dto.cep);

    // 2) Upload: a VLM baixa a imagem do MinIO.
    const objectKey = await this.storage.upload(image.buffer, image.mimeType);

    // 3) Classificação.
    let ia: Classificacao;
    try {
      ia = await this.vision.classify(
        await this.storage.getInternalUrl(objectKey),
      );
    } catch (err) {
      await this.removeOrphan(objectKey);
      throw err;
    }
    const statusImagem = ia.aprovada
      ? StatusImagem.APROVADA
      : StatusImagem.REJEITADA;
    const descricaoVlm = `${ia.rotulo} (confiança ${ia.confianca.toFixed(2)})`;

    // 4) Persistência.
    const createdAt = new Date();
    let ids: { idOcorrencia: number; idOrdem: number | null };
    try {
      ids = await this.db.transaction(async (conn) => {
        await this.localidades.save(endereco, conn);
        const idImagem = await this.problems.createImagem(
          { objectKey, status: statusImagem, descricaoVlm },
          conn,
        );
        const idOcorrencia = await this.problems.createOcorrencia(
          {
            idUsuario,
            idTipoOcorr: dto.idTipoOcorr,
            cep: dto.cep,
            latitude: dto.latitude,
            longitude: dto.longitude,
            idImagem,
            descricao: dto.descricao ?? null,
            createdAt,
          },
          conn,
        );
        if (!ia.aprovada) return { idOcorrencia, idOrdem: null };

        const idOrdem = await this.problems.createOrdemServico(
          idOcorrencia,
          createdAt,
          conn,
        );
        await this.problems.addHistorico(
          {
            idOrdemServico: idOrdem,
            statusAnterior: null,
            statusNovo: StatusOrdem.ABERTA,
            idUsuario,
            observacao: 'Aberta no envio da ocorrência',
            dataHora: createdAt,
          },
          conn,
        );
        return { idOcorrencia, idOrdem };
      });
    } catch (err) {
      // 5) Compensação: não deixa arquivo órfão no bucket.
      await this.removeOrphan(objectKey);
      // Token válido, mas o usuário não existe mais.
      const e = err as { code?: string; message?: string };
      if (
        e?.code === ER_NO_REFERENCED_ROW_2 &&
        e.message?.includes('fk_ocorr_usuario')
      ) {
        throw new UnauthorizedException('Usuário não encontrado');
      }
      throw err;
    }

    const base = {
      id: ids.idOcorrencia,
      idTipoOcorr: dto.idTipoOcorr,
      idTipoSugerido: ia.idTipoSugerido,
      latitude: dto.latitude,
      longitude: dto.longitude,
      cep: dto.cep,
      descricao: dto.descricao ?? null,
      descricaoVlm,
      rotuloIa: ia.rotulo,
      confiancaIa: ia.confianca,
    };

    // 6) Resposta.
    if (ids.idOrdem === null) {
      const body: ProblemRejectedDto = {
        ...base,
        statusCode: 422,
        statusImagem,
        message: 'A imagem não parece mostrar um problema urbano reconhecido',
      };
      throw new UnprocessableEntityException(body);
    }

    return {
      ...base,
      statusImagem,
      ordemServico: { id: ids.idOrdem, status: StatusOrdem.ABERTA },
      imagemUrl: await this.storage.getUrl(objectKey),
      createdAt,
    };
  }

  private async removeOrphan(objectKey: string): Promise<void> {
    await this.storage
      .delete(objectKey)
      .catch((err: Error) =>
        this.logger.error(
          `Falha ao remover objeto órfão ${objectKey}: ${err.message}`,
        ),
      );
  }

  async findOne(id: number): Promise<ProblemDetailDto> {
    const r = await this.problems.findDetail(id);
    if (!r) throw new NotFoundException('Ocorrência não encontrada');
    return {
      id: r.id_ocorrencia,
      idUsuario: r.id_usuario,
      idTipoOcorr: r.id_tipo_ocorr,
      tipo: r.descricao_tipo,
      departamento: r.nome_departamento,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      endereco: {
        cep: r.cep,
        logradouro: r.logradouro,
        bairro: r.bairro,
        cidade: r.cidade,
        uf: r.UF,
      },
      descricao: r.descricao,
      descricaoVlm: r.descricao_vlm,
      statusImagem: r.status_imagem,
      ordemServico:
        r.id_ordem_servico !== null && r.status_ordem !== null
          ? { id: r.id_ordem_servico, status: r.status_ordem }
          : null,
      imagemUrl: r.url ? await this.storage.getUrl(r.url) : null,
      createdAt: r.data_hora_criacao,
    };
  }

  /**
   * Gestor muda o status da ordem de serviço. O `FOR UPDATE` impede que duas
   * mudanças simultâneas partam do mesmo status.
   */
  updateStatus(
    idOcorrencia: number,
    gestorId: number,
    dto: UpdateStatusDto,
  ): Promise<HistoricoDto> {
    return this.db.transaction(async (conn) => {
      const ordem = await this.problems.findOrdemForUpdate(idOcorrencia, conn);
      if (!ordem) {
        if (!(await this.problems.exists(idOcorrencia, conn))) {
          throw new NotFoundException('Ocorrência não encontrada');
        }
        throw new ConflictException(
          'Ocorrência sem ordem de serviço (imagem rejeitada)',
        );
      }
      if (!canTransition(ordem.status_ordem, dto.status)) {
        throw new ConflictException(
          `Mudança de ${ordem.status_ordem} para ${dto.status} não é permitida`,
        );
      }

      const dataHora = new Date();
      await this.problems.updateOrdemStatus(
        ordem.id_ordem_servico,
        dto.status,
        conn,
      );
      const id = await this.problems.addHistorico(
        {
          idOrdemServico: ordem.id_ordem_servico,
          statusAnterior: ordem.status_ordem,
          statusNovo: dto.status,
          idUsuario: gestorId,
          observacao: dto.observacao ?? null,
          dataHora,
        },
        conn,
      );
      return {
        id,
        idOrdemServico: ordem.id_ordem_servico,
        statusAnterior: ordem.status_ordem,
        statusNovo: dto.status,
        alteradoPor: gestorId,
        observacao: dto.observacao ?? null,
        dataHora,
      };
    });
  }

  async getHistorico(idOcorrencia: number): Promise<HistoricoDto[]> {
    if (!(await this.problems.exists(idOcorrencia))) {
      throw new NotFoundException('Ocorrência não encontrada');
    }
    const rows = await this.problems.findHistorico(idOcorrencia);
    return rows.map(toHistorico);
  }
}

function toHistorico(r: HistoricoRow): HistoricoDto {
  return {
    id: r.id_historico,
    idOrdemServico: r.id_ordem_servico,
    statusAnterior: r.status_anterior,
    statusNovo: r.status_novo,
    alteradoPor: r.id_usuario,
    observacao: r.observacao,
    dataHora: r.data_hora,
  };
}
