import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let error = 'InternalServerError';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
        error = exception.name;
      } else if (typeof res === 'object' && res !== null) {
        const obj = res as Record<string, any>;
        message = obj.message || exception.message;
        error = obj.error || exception.name;
      }
    } else if (exception instanceof Error) {
      this.logger.error(`Unhandled Exception: ${exception.message}`, exception.stack);

      const errCode = (exception as any)?.code;
      if (exception.name === 'MulterError') {
        if (errCode === 'LIMIT_FILE_SIZE') {
          status = HttpStatus.PAYLOAD_TOO_LARGE;
          error = 'PayloadTooLarge';
          message = 'File size exceeds the maximum allowed upload limit.';
        } else {
          status = HttpStatus.BAD_REQUEST;
          error = 'UploadError';
          message = exception.message || 'File upload failed.';
        }
      } else if (errCode === 'ENOSPC') {
        message = 'Server storage is full (ENOSPC). Please free space or use YouTube/URL option.';
      } else if (exception.message?.toLowerCase().includes('unexpected end of form')) {
        status = HttpStatus.BAD_REQUEST;
        error = 'UploadInterrupted';
        message = 'Upload connection was interrupted before completion. Please try again.';
      } else {
        message = 'An unexpected error occurred';
      }
    } else {
      this.logger.error('Unknown exception caught', JSON.stringify(exception));
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      error,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}
