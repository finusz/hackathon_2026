import { HttpService } from '@nestjs/axios';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError, AxiosHeaders } from 'axios';
import { of, throwError } from 'rxjs';
import { EnvironmentVariables } from '../config/env.validation';
import { RotulosRepository } from './rotulos.repository';
import { VisionService } from './vision.service';

describe('VisionService.classify', () => {
  let http: { post: jest.Mock };
  let rotulos: { findAll: jest.Mock };
  let service: VisionService;

  const resposta = (data: unknown) => of({ data });

  beforeEach(() => {
    http = { post: jest.fn() };
    rotulos = {
      findAll: jest.fn().mockResolvedValue([
        { rotulo: 'pothole', idTipoOcorr: 2 },
        { rotulo: 'open_sewage', idTipoOcorr: 11 },
      ]),
    };
    const config = {
      get: (k: string) => (k === 'VLM_URL' ? 'http://vlm:8000/' : 30000),
    };
    service = new VisionService(
      http as unknown as HttpService,
      rotulos as unknown as RotulosRepository,
      config as unknown as ConfigService<EnvironmentVariables, true>,
    );
  });

  it('manda a URL e os rótulos do banco e devolve o tipo do rótulo', async () => {
    http.post.mockReturnValue(
      resposta({ label: 'open_sewage', confidence: 0.8, is_problem: true }),
    );

    await expect(service.classify('http://minio:9000/x')).resolves.toEqual({
      aprovada: true,
      rotulo: 'open_sewage',
      confianca: 0.8,
      idTipoSugerido: 11,
    });
    expect(http.post).toHaveBeenCalledWith(
      'http://vlm:8000/classify',
      { image_url: 'http://minio:9000/x', labels: ['pothole', 'open_sewage'] },
      { timeout: 30000 },
    );
  });

  it('not_a_problem: recusada, sem tipo', async () => {
    http.post.mockReturnValue(
      resposta({ label: 'not_a_problem', confidence: 0.9, is_problem: false }),
    );
    await expect(service.classify('u')).resolves.toMatchObject({
      aprovada: false,
      idTipoSugerido: null,
    });
  });

  it('confiança baixa (is_problem false): recusada, mas guarda o tipo', async () => {
    http.post.mockReturnValue(
      resposta({ label: 'pothole', confidence: 0.2, is_problem: false }),
    );
    await expect(service.classify('u')).resolves.toMatchObject({
      aprovada: false,
      idTipoSugerido: 2,
    });
  });

  it('VLM responde 400 (imagem ilegível): 400', async () => {
    const err = new AxiosError('bad', '400', undefined, undefined, {
      status: 400,
      statusText: 'Bad Request',
      data: {},
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
    http.post.mockReturnValue(throwError(() => err));
    await expect(service.classify('u')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('VLM fora do ar ou resposta estranha: 503', async () => {
    http.post.mockReturnValue(throwError(() => new Error('ECONNREFUSED')));
    await expect(service.classify('u')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    http.post.mockReturnValue(resposta({ answer: 'pothole' }));
    await expect(service.classify('u')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('sem rótulos no banco: 503 sem chamar a VLM', async () => {
    rotulos.findAll.mockResolvedValue([]);
    await expect(service.classify('u')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(http.post).not.toHaveBeenCalled();
  });
});
