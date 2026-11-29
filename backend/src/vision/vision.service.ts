import { HttpService } from '@nestjs/axios';
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import { EnvironmentVariables } from '../config/env.validation';
import { RotulosRepository } from './rotulos.repository';

/** Resposta de `POST /classify` da VLM (vlm/moondream_vlm.py). */
export interface ClassifyResponse {
  label: string;
  confidence: number;
  is_problem: boolean;
}

export interface Classificacao {
  /** A VLM considerou um problema urbano (rótulo != not_a_problem e confiança ≥ 0,4). */
  aprovada: boolean;
  rotulo: string;
  confianca: number;
  /** Tipo do banco ligado ao rótulo (null para not_a_problem). */
  idTipoSugerido: number | null;
}

/**
 * Cliente da VLM. A VLM baixa a imagem pela URL (precisa estar em
 * ALLOWED_HOSTS dela) e escolhe um dos rótulos enviados.
 */
@Injectable()
export class VisionService {
  private readonly logger = new Logger(VisionService.name);
  private readonly baseUrl: string;
  private readonly timeout: number;

  constructor(
    private readonly http: HttpService,
    private readonly rotulos: RotulosRepository,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.baseUrl = config.get('VLM_URL', { infer: true }).replace(/\/+$/, '');
    this.timeout = config.get('VLM_TIMEOUT_MS', { infer: true });
  }

  async classify(imageUrl: string): Promise<Classificacao> {
    const rotulos = await this.rotulos.findAll();
    if (rotulos.length === 0) {
      this.logger.error('Tabela rotulos_vlm vazia');
      throw new ServiceUnavailableException(
        'Classificação indisponível: nenhum tipo configurado para a IA.',
      );
    }

    let data: ClassifyResponse;
    try {
      ({ data } = await firstValueFrom(
        this.http.post<ClassifyResponse>(
          `${this.baseUrl}/classify`,
          { image_url: imageUrl, labels: rotulos.map((r) => r.rotulo) },
          { timeout: this.timeout },
        ),
      ));
    } catch (err) {
      // 400 = a VLM não conseguiu abrir a imagem (passou pela checagem de
      // bytes mágicos, mas está corrompida).
      if (isAxiosError(err) && err.response?.status === 400) {
        throw new BadRequestException('Imagem inválida');
      }
      this.logger.error(`Falha ao chamar a VLM: ${(err as Error).message}`);
      throw new ServiceUnavailableException(
        'Serviço de análise de imagem indisponível. Tente novamente.',
      );
    }

    if (
      typeof data?.label !== 'string' ||
      typeof data.confidence !== 'number' ||
      typeof data.is_problem !== 'boolean'
    ) {
      this.logger.error(`Resposta inesperada da VLM: ${JSON.stringify(data)}`);
      throw new ServiceUnavailableException(
        'Serviço de análise de imagem indisponível. Tente novamente.',
      );
    }

    const tipo = rotulos.find((r) => r.rotulo === data.label);
    return {
      aprovada: data.is_problem && tipo !== undefined,
      rotulo: data.label,
      confianca: data.confidence,
      idTipoSugerido: tipo?.idTipoOcorr ?? null,
    };
  }
}
