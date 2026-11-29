import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { StatusImagem, StatusOrdem } from '../common/enums/status.enum';
import { DatabaseService } from '../database/database.service';
import { LocalidadesRepository } from '../localidades/localidades.repository';
import { LocalidadesService } from '../localidades/localidades.service';
import { StorageService } from '../storage/storage.service';
import { TiposOcorrenciaRepository } from '../tipos-ocorrencia/tipos-ocorrencia.repository';
import { VisionService } from '../vision/vision.service';
import { CreateProblemDto } from './dto/create-problem.dto';
import { ValidatedImage } from './pipes/image-file.pipe';
import { ProblemsRepository } from './problems.repository';
import { ProblemsService } from './problems.service';

describe('ProblemsService', () => {
  const image: ValidatedImage = {
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]),
    mimeType: 'image/jpeg',
    size: 4,
  };
  const dto: CreateProblemDto = {
    latitude: -23.6036,
    longitude: -46.9196,
    cep: '06700000',
    idTipoOcorr: 2,
    descricao: 'Buraco na faixa da direita',
  };
  const conn = { tag: 'conn' };
  const endereco = {
    cep: '06700000',
    logradouro: 'Rua das Flores',
    bairro: 'Centro',
    cidade: 'Cotia',
    uf: 'SP',
  };

  let db: { transaction: jest.Mock };
  let problems: {
    createImagem: jest.Mock;
    createOcorrencia: jest.Mock;
    createOrdemServico: jest.Mock;
    addHistorico: jest.Mock;
    findOrdemForUpdate: jest.Mock;
    updateOrdemStatus: jest.Mock;
    exists: jest.Mock;
    findHistorico: jest.Mock;
  };
  let localidades: { save: jest.Mock };
  let enderecos: { resolve: jest.Mock };
  let tipos: { findById: jest.Mock };
  let storage: {
    upload: jest.Mock;
    delete: jest.Mock;
    getUrl: jest.Mock;
    getInternalUrl: jest.Mock;
  };
  let vision: { classify: jest.Mock };
  let service: ProblemsService;

  beforeEach(() => {
    db = {
      transaction: jest.fn((fn: (c: unknown) => unknown) => fn(conn)),
    };
    problems = {
      createImagem: jest.fn().mockResolvedValue(21),
      createOcorrencia: jest.fn().mockResolvedValue(31),
      createOrdemServico: jest.fn().mockResolvedValue(41),
      addHistorico: jest.fn().mockResolvedValue(51),
      findOrdemForUpdate: jest.fn().mockResolvedValue({
        id_ordem_servico: 41,
        status_ordem: StatusOrdem.ABERTA,
      }),
      updateOrdemStatus: jest.fn(),
      exists: jest.fn().mockResolvedValue(true),
      findHistorico: jest.fn().mockResolvedValue([]),
    };
    localidades = { save: jest.fn() };
    enderecos = { resolve: jest.fn().mockResolvedValue(endereco) };
    tipos = { findById: jest.fn().mockResolvedValue({ id: 2 }) };
    storage = {
      upload: jest.fn().mockResolvedValue('problems/abc.jpg'),
      delete: jest.fn().mockResolvedValue(undefined),
      getUrl: jest.fn().mockResolvedValue('http://minio/signed'),
      getInternalUrl: jest.fn().mockResolvedValue('http://minio:9000/interna'),
    };
    vision = {
      classify: jest.fn().mockResolvedValue({
        aprovada: true,
        rotulo: 'pothole',
        confianca: 0.87,
        idTipoSugerido: 2,
      }),
    };

    service = new ProblemsService(
      db as unknown as DatabaseService,
      problems as unknown as ProblemsRepository,
      localidades as unknown as LocalidadesRepository,
      enderecos as unknown as LocalidadesService,
      tipos as unknown as TiposOcorrenciaRepository,
      storage as unknown as StorageService,
      vision as unknown as VisionService,
    );
  });

  it('aprovada: grava imagem, ocorrência e abre ordem de serviço', async () => {
    const res = await service.create(7, dto, image);

    expect(enderecos.resolve).toHaveBeenCalledWith('06700000');
    expect(localidades.save).toHaveBeenCalledWith(endereco, conn);
    expect(problems.createImagem).toHaveBeenCalledWith(
      {
        objectKey: 'problems/abc.jpg',
        status: StatusImagem.APROVADA,
        descricaoVlm: 'pothole (confiança 0.87)',
      },
      conn,
    );
    expect(problems.createOcorrencia).toHaveBeenCalledWith(
      expect.objectContaining({
        idUsuario: 7,
        idTipoOcorr: 2,
        idImagem: 21,
        latitude: -23.6036,
        longitude: -46.9196,
      }),
      conn,
    );
    expect(problems.createOrdemServico).toHaveBeenCalledWith(
      31,
      expect.any(Date),
      conn,
    );
    expect(problems.addHistorico).toHaveBeenCalledWith(
      expect.objectContaining({
        idOrdemServico: 41,
        statusAnterior: null,
        statusNovo: StatusOrdem.ABERTA,
        idUsuario: 7,
      }),
      conn,
    );
    expect(res).toMatchObject({
      id: 31,
      statusImagem: StatusImagem.APROVADA,
      ordemServico: { id: 41, status: StatusOrdem.ABERTA },
      idTipoSugerido: 2,
      imagemUrl: 'http://minio/signed',
      rotuloIa: 'pothole',
      confiancaIa: 0.87,
    });
    expect(vision.classify).toHaveBeenCalledWith('http://minio:9000/interna');
  });

  it('rejeitada: grava como rejeitada, sem ordem de serviço, e responde 422', async () => {
    vision.classify.mockResolvedValue({
      aprovada: false,
      rotulo: 'not_a_problem',
      confianca: 0.91,
      idTipoSugerido: null,
    });

    const err = await service.create(7, dto, image).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      id: 31,
      statusImagem: StatusImagem.REJEITADA,
      idTipoSugerido: null,
      descricaoVlm: 'not_a_problem (confiança 0.91)',
      rotuloIa: 'not_a_problem',
    });
    expect(problems.createImagem).toHaveBeenCalledWith(
      expect.objectContaining({ status: StatusImagem.REJEITADA }),
      conn,
    );
    expect(problems.createOrdemServico).not.toHaveBeenCalled();
    expect(problems.addHistorico).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('tipo inexistente: 400 sem chamar a VLM', async () => {
    tipos.findById.mockResolvedValue(null);

    await expect(service.create(7, dto, image)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(vision.classify).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('remove o objeto do MinIO se a transação falhar', async () => {
    const dbError = new Error('deadlock');
    db.transaction.mockRejectedValue(dbError);

    await expect(service.create(7, dto, image)).rejects.toBe(dbError);
    expect(storage.delete).toHaveBeenCalledWith('problems/abc.jpg');
  });

  it('remove o objeto do MinIO se a VLM falhar', async () => {
    const vlmError = new Error('VLM fora do ar');
    vision.classify.mockRejectedValue(vlmError);

    await expect(service.create(7, dto, image)).rejects.toBe(vlmError);
    expect(storage.delete).toHaveBeenCalledWith('problems/abc.jpg');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('CEP não encontrado no ViaCEP: 400 sem chamar a VLM', async () => {
    enderecos.resolve.mockRejectedValue(
      new BadRequestException('CEP não encontrado'),
    );

    await expect(service.create(7, dto, image)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(vision.classify).not.toHaveBeenCalled();
  });

  describe('updateStatus', () => {
    it('aberta → em_andamento: atualiza a OS e grava o histórico com o gestor', async () => {
      const res = await service.updateStatus(31, 11, {
        status: StatusOrdem.EM_ANDAMENTO,
        observacao: 'Equipe a caminho',
      });

      expect(problems.findOrdemForUpdate).toHaveBeenCalledWith(31, conn);
      expect(problems.updateOrdemStatus).toHaveBeenCalledWith(
        41,
        StatusOrdem.EM_ANDAMENTO,
        conn,
      );
      expect(problems.addHistorico).toHaveBeenCalledWith(
        expect.objectContaining({
          idOrdemServico: 41,
          statusAnterior: StatusOrdem.ABERTA,
          statusNovo: StatusOrdem.EM_ANDAMENTO,
          idUsuario: 11,
          observacao: 'Equipe a caminho',
        }),
        conn,
      );
      expect(res).toMatchObject({ id: 51, alteradoPor: 11 });
    });

    it('mudança fora do fluxo: 409 sem gravar', async () => {
      await expect(
        service.updateStatus(31, 11, { status: StatusOrdem.CONCLUIDA }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(problems.updateOrdemStatus).not.toHaveBeenCalled();
    });

    it('ocorrência inexistente: 404', async () => {
      problems.findOrdemForUpdate.mockResolvedValue(null);
      problems.exists.mockResolvedValue(false);

      await expect(
        service.updateStatus(999, 11, { status: StatusOrdem.CANCELADA }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('ocorrência rejeitada (sem OS): 409', async () => {
      problems.findOrdemForUpdate.mockResolvedValue(null);

      await expect(
        service.updateStatus(31, 11, { status: StatusOrdem.CANCELADA }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  it('getHistorico de ocorrência inexistente: 404', async () => {
    problems.exists.mockResolvedValue(false);
    await expect(service.getHistorico(999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
