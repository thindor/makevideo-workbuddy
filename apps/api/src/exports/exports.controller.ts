import { Controller, Get, Param, Req, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequestWithUser, SessionGuard } from '../auth/guards';
import { ExportsService } from './exports.service';

@ApiTags('exports')
@Controller('projects/:id/exports')
@UseGuards(SessionGuard)
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Get()
  list(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.exports.list(req.user!.workspaceId, id);
  }

  @Get(':kind')
  async download(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Param('kind') kind: string,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.exports.build(req.user!.workspaceId, id, kind);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="export"; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    res.send(result.body);
  }
}
