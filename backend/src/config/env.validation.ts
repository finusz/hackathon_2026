import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  validateSync,
} from 'class-validator';

const toBoolean = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

export class EnvironmentVariables {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 3000;

  // --- MySQL ---
  @IsString()
  @IsNotEmpty()
  DB_HOST!: string;

  @Type(() => Number)
  @IsInt()
  DB_PORT = 3306;

  @IsString()
  @IsNotEmpty()
  DB_USER!: string;

  @IsString()
  DB_PASSWORD = '';

  @IsString()
  @IsNotEmpty()
  DB_NAME!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  DB_POOL_SIZE = 10;

  // --- JWT ---
  @IsString()
  @IsNotEmpty()
  JWT_SECRET!: string;

  /** Validade do token em segundos. */
  @Type(() => Number)
  @IsInt()
  @Min(60)
  JWT_EXPIRES_IN = 3600;

  // --- MinIO ---
  @IsString()
  @IsNotEmpty()
  MINIO_ENDPOINT!: string;

  @Type(() => Number)
  @IsInt()
  MINIO_PORT = 9000;

  @IsString()
  @IsNotEmpty()
  MINIO_ACCESS_KEY!: string;

  @IsString()
  @IsNotEmpty()
  MINIO_SECRET_KEY!: string;

  @IsString()
  @IsNotEmpty()
  MINIO_BUCKET = 'problemas';

  @Transform(toBoolean)
  @IsBoolean()
  MINIO_USE_SSL = false;

  /**
   * URL pública do MinIO usada para assinar as URLs devolvidas ao app
   * (ex.: http://192.168.0.10:9000). Se omitida, usa MINIO_ENDPOINT/PORT.
   */
  @Transform(({ value }: { value: unknown }) =>
    value === '' ? undefined : value,
  )
  @IsOptional()
  @IsUrl({ require_tld: false, require_protocol: true })
  MINIO_PUBLIC_URL?: string;

  /** Validade da URL assinada da imagem, em segundos. */
  @Type(() => Number)
  @IsInt()
  @Min(60)
  MINIO_URL_EXPIRES_IN = 3600;

  // --- VLM ---
  @IsUrl({ require_tld: false, require_protocol: true })
  VLM_URL!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1000)
  VLM_TIMEOUT_MS = 30000;

  // --- ViaCEP (endereço completo a partir do CEP) ---
  @IsUrl({ require_tld: false, require_protocol: true })
  VIACEP_URL = 'https://viacep.com.br/ws';

  @Type(() => Number)
  @IsInt()
  @Min(500)
  VIACEP_TIMEOUT_MS = 5000;
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: false,
    exposeDefaultValues: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });
  if (errors.length > 0) {
    const details = errors
      .map(
        (e) =>
          `  - ${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`,
      )
      .join('\n');
    throw new Error(`Variáveis de ambiente inválidas:\n${details}`);
  }
  return validated;
}
