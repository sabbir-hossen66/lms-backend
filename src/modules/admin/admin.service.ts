import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Role, RequestStatus } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class AdminService implements OnModuleInit {
  private readonly logger = new Logger(AdminService.name);

  constructor(private prisma: PrismaService) {}

  async onModuleInit() {
    // Automatically clean up orphaned files & leftover .tmp upload chunks on boot
    try {
      const result = await this.cleanupUnusedStorage(10 * 60 * 1000);
      if (result.deletedCount > 0) {
        this.logger.log(
          `Auto-cleanup freed ${result.freedMB} MB (${result.deletedCount} unused file(s))`,
        );
      }
    } catch (err: any) {
      this.logger.warn(`Startup storage cleanup skipped: ${err?.message}`);
    }
  }

  async getDashboardStats() {
    const fourteenDaysAgo = new Date();
    fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 13);
    fourteenDaysAgo.setHours(0, 0, 0, 0);

    const [
      totalStudents,
      totalCourses,
      pendingRequests,
      approvedRequests,
      revenueResult,
      recentSignups,
      signupsHistory,
      approvedRequestsHistory,
      mostWatchedRaw,
    ] = await Promise.all([
      this.prisma.user.count({ where: { role: Role.STUDENT } }),
      this.prisma.course.count(),
      this.prisma.accessRequest.count({ where: { status: RequestStatus.PENDING } }),
      this.prisma.accessRequest.count({ where: { status: RequestStatus.APPROVED } }),
      this.prisma.accessRequest.aggregate({
        where: { status: RequestStatus.APPROVED },
        _sum: { amount: true },
      }),
      this.prisma.user.findMany({
        where: { role: Role.STUDENT },
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          isBlocked: true,
          createdAt: true,
          _count: { select: { enrollments: true } },
        },
      }),
      this.prisma.user.findMany({
        where: {
          role: Role.STUDENT,
          createdAt: { gte: fourteenDaysAgo },
        },
        select: { createdAt: true },
      }),
      this.prisma.accessRequest.findMany({
        where: {
          status: RequestStatus.APPROVED,
          createdAt: { gte: fourteenDaysAgo },
        },
        select: { createdAt: true, amount: true },
      }),
      this.prisma.watchSession.groupBy({
        by: ['courseId'],
        _sum: { watchedSeconds: true },
        orderBy: {
          _sum: {
            watchedSeconds: 'desc',
          },
        },
        take: 5,
      }),
    ]);

    // Format 14 days chart data
    const daysMap = new Map<string, { date: string; signups: number; revenue: number }>();
    const chartsData: Array<{ date: string; day: string; signups: number; revenue: number }> = [];

    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const iso = d.toISOString().split('T')[0];
      const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      daysMap.set(iso, { date: iso, signups: 0, revenue: 0 });
      chartsData.push({ date: iso, day, signups: 0, revenue: 0 });
    }

    signupsHistory.forEach((u) => {
      const key = u.createdAt.toISOString().split('T')[0];
      const item = daysMap.get(key);
      if (item) item.signups++;
    });

    approvedRequestsHistory.forEach((r) => {
      const key = r.createdAt.toISOString().split('T')[0];
      const item = daysMap.get(key);
      if (item) item.revenue += r.amount;
    });

    chartsData.forEach((cd) => {
      const item = daysMap.get(cd.date);
      if (item) {
        cd.signups = item.signups;
        cd.revenue = item.revenue;
      }
    });

    // Populate Most Watched Courses with Titles
    const courseIds = mostWatchedRaw.map((mw) => mw.courseId);
    const coursesInfo = await this.prisma.course.findMany({
      where: { id: { in: courseIds } },
      select: { id: true, title: true, price: true, thumbnail: true },
    });
    const coursesMap = new Map(coursesInfo.map((c) => [c.id, c]));

    const mostWatchedCourses = mostWatchedRaw.map((mw) => {
      const c = coursesMap.get(mw.courseId);
      return {
        courseId: mw.courseId,
        title: c?.title || 'Unknown Course',
        thumbnail: c?.thumbnail || null,
        totalWatchMinutes: Math.round(((mw._sum.watchedSeconds || 0) / 60) * 10) / 10,
      };
    });

    return {
      stats: {
        totalStudents,
        totalCourses,
        pendingRequests,
        approvedRequests,
        revenue: revenueResult._sum.amount || 0,
      },
      charts: chartsData,
      mostWatchedCourses,
      recentSignups,
    };
  }

  private getStorageBaseDir(): string {
    const rawDir = process.env.STORAGE_LOCAL_DIR || './uploads';
    return path.resolve(process.cwd(), rawDir);
  }

  private async getReferencedStorageKeys(): Promise<Set<string>> {
    const [courses, videos] = await Promise.all([
      this.prisma.course.findMany({ select: { thumbnail: true } }),
      this.prisma.video.findMany({ select: { storageKey: true, thumbnailUrl: true } }),
    ]);

    const referenced = new Set<string>();
    const addPath = (val?: string | null) => {
      if (!val || val.startsWith('http://') || val.startsWith('https://')) return;
      const normalized = val.replace(/^\/?uploads\//, '').replace(/^\/+/, '');
      if (normalized) referenced.add(normalized);
    };

    courses.forEach((c) => addPath(c.thumbnail));
    videos.forEach((v) => {
      addPath(v.storageKey);
      addPath(v.thumbnailUrl);
    });

    return referenced;
  }

  private async scanStorageFiles(baseDir: string): Promise<Array<{ relPath: string; fullPath: string; size: number; mtimeMs: number }>> {
    const results: Array<{ relPath: string; fullPath: string; size: number; mtimeMs: number }> = [];
    const subDirs = ['videos', 'thumbnails', ''];

    for (const sub of subDirs) {
      const dir = sub ? path.join(baseDir, sub) : baseDir;
      if (!fs.existsSync(dir)) continue;

      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const fullPath = path.join(dir, entry.name);
        const relPath = sub ? `${sub}/${entry.name}` : entry.name;
        const stat = await fs.promises.stat(fullPath);
        results.push({ relPath, fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }

    return results;
  }

  async getStorageStats() {
    const baseDir = this.getStorageBaseDir();
    const [referenced, allFiles] = await Promise.all([
      this.getReferencedStorageKeys(),
      this.scanStorageFiles(baseDir),
    ]);

    let totalBytes = 0;
    let orphanBytes = 0;
    let orphanCount = 0;

    for (const f of allFiles) {
      totalBytes += f.size;
      const isTemp = path.basename(f.relPath).startsWith('.tmp-');
      if (isTemp || !referenced.has(f.relPath)) {
        orphanBytes += f.size;
        orphanCount++;
      }
    }

    return {
      totalFiles: allFiles.length,
      usedMB: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
      orphanFiles: orphanCount,
      orphanMB: Math.round((orphanBytes / (1024 * 1024)) * 100) / 100,
    };
  }

  async cleanupUnusedStorage(minAgeMs = 0) {
    const baseDir = this.getStorageBaseDir();
    const [referenced, allFiles] = await Promise.all([
      this.getReferencedStorageKeys(),
      this.scanStorageFiles(baseDir),
    ]);

    const now = Date.now();
    let deletedCount = 0;
    let freedBytes = 0;
    let remainingBytes = 0;
    let remainingFilesCount = 0;
    const deletedFiles: string[] = [];

    for (const f of allFiles) {
      const isTemp = path.basename(f.relPath).startsWith('.tmp-');
      const isOrphan = isTemp || !referenced.has(f.relPath);
      const isOldEnough = now - f.mtimeMs >= minAgeMs;

      if (isOrphan && isOldEnough) {
        try {
          await fs.promises.unlink(f.fullPath);
          deletedCount++;
          freedBytes += f.size;
          deletedFiles.push(f.relPath);
        } catch (err: any) {
          this.logger.warn(`Failed to delete orphan file ${f.relPath}: ${err?.message}`);
          remainingBytes += f.size;
          remainingFilesCount++;
        }
      } else {
        remainingBytes += f.size;
        remainingFilesCount++;
      }
    }

    return {
      deletedCount,
      freedMB: Math.round((freedBytes / (1024 * 1024)) * 100) / 100,
      remainingFilesCount,
      remainingMB: Math.round((remainingBytes / (1024 * 1024)) * 100) / 100,
      deletedFiles,
    };
  }
}
