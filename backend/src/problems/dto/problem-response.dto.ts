import { ApiProperty } from '@nestjs/swagger';
import { StatusImagem, StatusOrdem } from '../../common/enums/status.enum';

export class OrdemServicoDto {
  @ApiProperty({ example: 11 })
  id!: number;

  @ApiProperty({ enum: StatusOrdem, example: StatusOrdem.ABERTA })
  status!: StatusOrdem;
}

class ProblemBaseDto {
  @ApiProperty({ example: 11, description: 'id_ocorrencia' })
  id!: number;

  @ApiProperty({ example: 2 })
  idTipoOcorr!: number;

  @ApiProperty({
    example: 2,
    nullable: true,
    type: Number,
    description: 'Tipo que a IA escolheu pela foto (dica; o tipo gravado é o do usuário)',
  })
  idTipoSugerido!: number | null;

  @ApiProperty({ example: -23.6036 })
  latitude!: number;

  @ApiProperty({ example: -46.9196 })
  longitude!: number;

  @ApiProperty({ example: '06700000' })
  cep!: string;

  @ApiProperty({ nullable: true, type: String })
  descricao!: string | null;

  @ApiProperty({
    example: 'pothole (confiança 0.87)',
    description:
      'Resumo da classificação da IA (fica em imagens.descricao_vlm)',
  })
  descricaoVlm!: string;

  @ApiProperty({
    example: 'pothole',
    description:
      'Rótulo escolhido pela IA (not_a_problem quando não é problema)',
  })
  rotuloIa!: string;

  @ApiProperty({ example: 0.87, description: 'Confiança da IA, de 0 a 1' })
  confiancaIa!: number;
}

export class ProblemResponseDto extends ProblemBaseDto {
  @ApiProperty({
    enum: [StatusImagem.APROVADA],
    example: StatusImagem.APROVADA,
  })
  statusImagem!: StatusImagem;

  @ApiProperty({ type: OrdemServicoDto })
  ordemServico!: OrdemServicoDto;

  @ApiProperty({ description: 'URL assinada, com validade curta' })
  imagemUrl!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

/** Corpo do 422: a ocorrência fica gravada como rejeitada, sem ordem de serviço. */
export class ProblemRejectedDto extends ProblemBaseDto {
  @ApiProperty({ example: 422 })
  statusCode!: number;

  @ApiProperty({
    enum: [StatusImagem.REJEITADA],
    example: StatusImagem.REJEITADA,
  })
  statusImagem!: StatusImagem;

  @ApiProperty({
    example: 'A imagem não parece mostrar um problema urbano reconhecido',
  })
  message!: string;
}
