import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  CurrentUser,
  type AuthUser,
} from '../common/decorators/current-user.decorator';
import { Papel } from '../common/enums/status.enum';
import {
  CreateProblemDto,
  CreateProblemMultipartDto,
} from './dto/create-problem.dto';
import { ProblemDetailDto } from './dto/problem-detail.dto';
import {
  ProblemRejectedDto,
  ProblemResponseDto,
} from './dto/problem-response.dto';
import { HistoricoDto, UpdateStatusDto } from './dto/update-status.dto';
import {
  ImageFilePipe,
  MAX_IMAGE_BYTES,
  type ValidatedImage,
} from './pipes/image-file.pipe';
import { ProblemsService } from './problems.service';

@ApiTags('problems')
@ApiBearerAuth()
@Controller('problems')
@UseGuards(JwtAuthGuard)
export class ProblemsController {
  constructor(private readonly problemsService: ProblemsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('imagem', {
      // Sem `storage`: o multer mantém o arquivo em memória (file.buffer).
      // Multer corta acima do limite e o Nest responde 413.
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CreateProblemMultipartDto })
  @ApiCreatedResponse({
    type: ProblemResponseDto,
    description: 'Ocorrência aprovada: gravada com ordem de serviço aberta',
  })
  @ApiBadRequestResponse({
    description:
      'Campos inválidos, idTipoOcorr inexistente ou imagem ausente/corrompida',
  })
  @ApiUnauthorizedResponse({
    description: 'Token ausente, inválido ou expirado',
  })
  @ApiPayloadTooLargeResponse({ description: 'Imagem acima de 10 MB' })
  @ApiUnsupportedMediaTypeResponse({ description: 'Imagem não é JPEG/PNG' })
  @ApiUnprocessableEntityResponse({
    type: ProblemRejectedDto,
    description:
      'A IA não reconheceu um problema urbano na foto. A ocorrência fica gravada com a imagem rejeitada e sem ordem de serviço.',
  })
  @ApiServiceUnavailableResponse({
    description: 'Serviço VLM ou ViaCEP indisponível',
  })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateProblemDto,
    @UploadedFile(ImageFilePipe) image: ValidatedImage,
  ): Promise<ProblemResponseDto> {
    return this.problemsService.create(user.id, dto, image);
  }

  @Get(':id')
  @ApiOkResponse({ type: ProblemDetailDto })
  @ApiNotFoundResponse({ description: 'Ocorrência inexistente' })
  findOne(@Param('id', ParseIntPipe) id: number): Promise<ProblemDetailDto> {
    return this.problemsService.findOne(id);
  }

  @Patch(':id/status')
  @UseGuards(RolesGuard)
  @Roles(Papel.GESTOR)
  @ApiOkResponse({ type: HistoricoDto, description: 'Registro do histórico' })
  @ApiForbiddenResponse({ description: 'Só gestor' })
  @ApiNotFoundResponse({ description: 'Ocorrência inexistente' })
  @ApiConflictResponse({
    description: 'Mudança fora do fluxo ou ocorrência sem ordem de serviço',
  })
  updateStatus(
    @CurrentUser() gestor: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStatusDto,
  ): Promise<HistoricoDto> {
    return this.problemsService.updateStatus(id, gestor.id, dto);
  }

  @Get(':id/historico')
  @ApiOkResponse({ type: HistoricoDto, isArray: true })
  @ApiNotFoundResponse({ description: 'Ocorrência inexistente' })
  getHistorico(@Param('id', ParseIntPipe) id: number): Promise<HistoricoDto[]> {
    return this.problemsService.getHistorico(id);
  }
}
