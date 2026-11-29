import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

export interface RotuloVlm {
  rotulo: string;
  idTipoOcorr: number;
}

/** `rotulos_vlm`: rótulo que a VLM devolve → tipo de ocorrência. */
@Injectable()
export class RotulosRepository {
  constructor(private readonly db: DatabaseService) {}

  async findAll(): Promise<RotuloVlm[]> {
    const rows = await this.db.query<{ rotulo: string; id_tipo_ocorr: number }>(
      'SELECT rotulo, id_tipo_ocorr FROM rotulos_vlm ORDER BY rotulo',
    );
    return rows.map((r) => ({
      rotulo: r.rotulo,
      idTipoOcorr: r.id_tipo_ocorr,
    }));
  }
}
