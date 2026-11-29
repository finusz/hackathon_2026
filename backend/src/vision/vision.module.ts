import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { RotulosRepository } from './rotulos.repository';
import { VisionService } from './vision.service';

@Module({
  imports: [HttpModule],
  providers: [VisionService, RotulosRepository],
  exports: [VisionService],
})
export class VisionModule {}
