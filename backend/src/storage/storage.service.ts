import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from 'minio';
import { randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../config/env.validation';

// Região fixa: evita que o SDK faça uma requisição extra para descobri-la
// (o que quebraria a assinatura feita com o cliente público).
const REGION = 'us-east-1';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: Client;
  /** Cliente só para assinar URLs com o host que o app enxerga. */
  private readonly publicClient: Client;
  private readonly bucket: string;
  private readonly urlExpiresIn: number;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const accessKey = config.get('MINIO_ACCESS_KEY', { infer: true });
    const secretKey = config.get('MINIO_SECRET_KEY', { infer: true });

    this.bucket = config.get('MINIO_BUCKET', { infer: true });
    this.urlExpiresIn = config.get('MINIO_URL_EXPIRES_IN', { infer: true });
    this.client = new Client({
      endPoint: config.get('MINIO_ENDPOINT', { infer: true }),
      port: config.get('MINIO_PORT', { infer: true }),
      useSSL: config.get('MINIO_USE_SSL', { infer: true }),
      accessKey,
      secretKey,
      region: REGION,
    });

    const publicUrl = config.get('MINIO_PUBLIC_URL', { infer: true });
    if (publicUrl) {
      const url = new URL(publicUrl);
      const useSSL = url.protocol === 'https:';
      this.publicClient = new Client({
        endPoint: url.hostname,
        port: url.port ? Number(url.port) : useSSL ? 443 : 80,
        useSSL,
        accessKey,
        secretKey,
        region: REGION,
      });
    } else {
      this.publicClient = this.client;
    }
  }

  async onModuleInit() {
    const exists = await this.client.bucketExists(this.bucket);
    if (!exists) {
      await this.client.makeBucket(this.bucket, REGION);
      this.logger.log(`Bucket "${this.bucket}" criado`);
    }
  }

  /** Sobe o arquivo e devolve a chave do objeto (`problems/<uuid>.<ext>`). */
  async upload(buffer: Buffer, mimeType: string): Promise<string> {
    const ext = EXTENSIONS[mimeType] ?? 'bin';
    const objectKey = `problems/${randomUUID()}.${ext}`;
    await this.client.putObject(this.bucket, objectKey, buffer, buffer.length, {
      'Content-Type': mimeType,
    });
    return objectKey;
  }

  async delete(objectKey: string): Promise<void> {
    await this.client.removeObject(this.bucket, objectKey);
  }

  /**
   * URL assinada com o host interno do MinIO (MINIO_ENDPOINT), para outro
   * serviço da mesma rede baixar o objeto, como a VLM. Vale 5 minutos.
   */
  getInternalUrl(objectKey: string): Promise<string> {
    return this.client.presignedGetObject(this.bucket, objectKey, 300);
  }

  /**
   * URL assinada com validade curta (MINIO_URL_EXPIRES_IN). Valores que já
   * são URLs (registros antigos do seed em `imagens.url`) voltam como estão.
   */
  async getUrl(objectKey: string): Promise<string> {
    if (/^https?:\/\//i.test(objectKey)) return objectKey;
    return this.publicClient.presignedGetObject(
      this.bucket,
      objectKey,
      this.urlExpiresIn,
    );
  }
}
