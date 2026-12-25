import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Headers,
  Res,
  UseInterceptors,
  UploadedFile,
  UseGuards,
  Inject,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle } from '@nestjs/throttler';
import { Response } from 'express';
import { diskStorage, memoryStorage } from 'multer';
import * as path from 'path';
import * as fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { VideosService } from './videos.service';
import { CreateVideoDto } from './dto/create-video.dto';
import { UpdateVideoDto } from './dto/update-video.dto';
import { UploadChunkDto } from './dto/upload-chunk.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthUser } from '../../common/types/auth-user.type';
import { Role } from '@prisma/client';
import { CourseAccessGuard } from '../../common/guards/course-access.guard';
import { UploadedFileInput, IStorageService, STORAGE_SERVICE } from '../storage/storage.interface';
import { FileSecurityUtil } from '../storage/file-security.util';

@ApiTags('Videos')
@ApiBearerAuth()
@Controller({ path: 'videos', version: '1' })
export class VideosController {
  constructor(
    private videosService: VideosService,
    @Inject(STORAGE_SERVICE) private storageService: IStorageService,
  ) {}

  @Roles(Role.ADMIN)
  @Post('upload')
  @ApiOperation({ summary: 'Admin upload raw video file' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (req, file, cb) => {
          const baseDir = process.env.STORAGE_LOCAL_DIR || './uploads';
          const dest = path.resolve(process.cwd(), baseDir, 'videos');
          if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
          cb(null, dest);
        },
        filename: (req, file, cb) => {
          const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
          cb(null, `${uuidv4()}${ext}`);
        },
      }),
      limits: { fileSize: 1024 * 1024 * 1024 }, // 1GB limit
      fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const allowedExts = ['.mp4', '.webm', '.mov', '.mkv', '.m4v', '.avi'];
        if (allowedExts.includes(ext)) {
          cb(null, true);
        } else {
          cb(
            new BadRequestException(
              `Unsupported format: ${ext}. Supported: mp4, webm, mov, mkv`,
            ),
            false,
          );
        }
      },
    }),
  )
  async uploadVideo(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No video file provided or file format unsupported');
    }

    return {
      storageKey: `videos/${file.filename}`,
      fileSize: file.size,
      mimeType: file.mimetype || 'video/mp4',
      duration: 0,
    };
  }

  @Roles(Role.ADMIN)
  @SkipThrottle()
  @Post('upload-chunk')
  @ApiOperation({ summary: 'Admin upload video file in chunks (bypasses proxy timeouts)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 15 * 1024 * 1024 }, // Max 15MB per chunk
    }),
  )
  async uploadVideoChunk(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadChunkDto,
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('No chunk data provided');
    }

    const ext = path.extname(dto.originalName).toLowerCase() || '.mp4';
    const allowedExts = ['.mp4', '.webm', '.mov', '.mkv', '.m4v', '.avi'];
    if (!allowedExts.includes(ext)) {
      throw new BadRequestException(
        `Unsupported format: ${ext}. Supported: mp4, webm, mov, mkv`,
      );
    }

    const safeUploadId = dto.uploadId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeUploadId) {
      throw new BadRequestException('Invalid uploadId');
    }

    const baseDir = process.env.STORAGE_LOCAL_DIR || './uploads';
    const videosDir = path.resolve(process.cwd(), baseDir, 'videos');
    if (!fs.existsSync(videosDir)) {
      await fs.promises.mkdir(videosDir, { recursive: true });
    }

    const tempPath = path.join(videosDir, `.tmp-${safeUploadId}${ext}`);
    if (dto.chunkIndex === 0) {
      await fs.promises.writeFile(tempPath, file.buffer);
    } else {
      await fs.promises.appendFile(tempPath, file.buffer);
    }

    if (dto.chunkIndex >= dto.totalChunks - 1) {
      const finalFilename = `${uuidv4()}${ext}`;
      const finalPath = path.join(videosDir, finalFilename);
      await fs.promises.rename(tempPath, finalPath);
      const stat = await fs.promises.stat(finalPath);

      return {
        completed: true,
        storageKey: `videos/${finalFilename}`,
        fileSize: stat.size,
        mimeType: dto.mimeType || 'video/mp4',
        duration: 0,
      };
    }

    return {
      completed: false,
      chunkIndex: dto.chunkIndex,
    };
  }

  @Roles(Role.ADMIN)
  @Post('upload-thumbnail')
  @ApiOperation({ summary: 'Admin upload video thumbnail image' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
    }),
  )
  async uploadThumbnail(@UploadedFile() file: UploadedFileInput) {
    FileSecurityUtil.validateImageUpload(file);
    // Encode as Data URL so thumbnails persist in PostgreSQL across Render restarts
    const mimeType = file.mimetype || 'image/png';
    const dataUrl = `data:${mimeType};base64,${file.buffer.toString('base64')}`;
    return {
      thumbnailUrl: dataUrl,
      storageKey: dataUrl,
    };
  }

  @Roles(Role.ADMIN)
  @Post()
  @ApiOperation({ summary: 'Admin create video metadata in course' })
  async create(
    @Body() dto: CreateVideoDto,
    @CurrentUser('id') adminId: string,
  ) {
    return this.videosService.create(dto, adminId);
  }

  @Roles(Role.ADMIN)
  @Patch(':id')
  @ApiOperation({ summary: 'Admin update video details' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateVideoDto,
    @CurrentUser('id') adminId: string,
  ) {
    return this.videosService.update(id, dto, adminId);
  }

  @Roles(Role.ADMIN)
  @Delete(':id')
  @ApiOperation({ summary: 'Admin delete video and file' })
  async delete(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
  ) {
    return this.videosService.delete(id, adminId);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'Get video metadata (enrolled students, free preview, & admin)' })
  async findOne(
    @Param('id') id: string,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.videosService.findOne(id, user);
  }

  @Public()
  @Get(':id/stream')
  @UseGuards(CourseAccessGuard)
  @ApiOperation({ summary: 'Range-stream authenticated video content with HTTP 206 Partial Content' })
  async streamVideo(
    @Param('id') id: string,
    @Headers('range') range: string | undefined,
    @CurrentUser() user: AuthUser | undefined,
    @Res() res: Response,
  ) {
    await this.videosService.streamVideo(id, range, user, res);
  }
}
