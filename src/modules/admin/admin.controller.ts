import { Controller, Get, Post } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { AdminService } from './admin.service';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '@prisma/client';

@ApiTags('Admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller({ path: 'admin', version: '1' })
export class AdminController {
  constructor(private adminService: AdminService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Admin aggregate dashboard stats, charts, and metrics' })
  async getDashboard() {
    return this.adminService.getDashboardStats();
  }

  @Get('storage-stats')
  @ApiOperation({ summary: 'Get disk storage usage and unused/orphan file stats' })
  async getStorageStats() {
    return this.adminService.getStorageStats();
  }

  @Post('storage-cleanup')
  @ApiOperation({ summary: 'Remove unused/orphan files and temp chunks from storage volume' })
  async cleanupStorage() {
    return this.adminService.cleanupUnusedStorage(0);
  }
}
