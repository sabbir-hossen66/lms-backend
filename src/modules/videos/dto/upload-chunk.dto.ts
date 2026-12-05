import { IsNotEmpty, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UploadChunkDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  @IsString()
  @IsNotEmpty()
  uploadId!: string;

  @ApiProperty({ example: 0 })
  @IsNumber()
  @Min(0)
  chunkIndex!: number;

  @ApiProperty({ example: 10 })
  @IsNumber()
  @Min(1)
  totalChunks!: number;

  @ApiProperty({ example: 'dsa-move-zeros.mov' })
  @IsString()
  @IsNotEmpty()
  originalName!: string;

  @ApiPropertyOptional({ example: 'video/quicktime' })
  @IsString()
  @IsOptional()
  mimeType?: string;
}
