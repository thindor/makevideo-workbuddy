import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequestWithUser, SessionGuard } from '../auth/guards';
import { AssetsService } from './assets.service';
import { CompleteAssetDto, ListAssetsDto, UpdateAssetDto, UploadAuthorizationDto } from './dto';

@ApiTags('assets')
@Controller('assets')
@UseGuards(SessionGuard)
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Post('upload-authorization')
  uploadAuthorization(@Req() req: RequestWithUser, @Body() dto: UploadAuthorizationDto) {
    return this.assets.createUploadAuthorization(req.user!.workspaceId, dto);
  }

  @Post(':id/complete')
  complete(@Req() req: RequestWithUser, @Param('id') id: string, @Body() dto: CompleteAssetDto) {
    return this.assets.complete(req.user!.workspaceId, id, dto ?? {});
  }

  @Get()
  list(@Req() req: RequestWithUser, @Query() query: ListAssetsDto) {
    return this.assets.list(req.user!.workspaceId, query);
  }

  @Get(':id')
  detail(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.assets.detail(req.user!.workspaceId, id);
  }

  @Get(':id/usage')
  usage(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.assets.usage(req.user!.workspaceId, id);
  }

  @Post(':id/url')
  signedUrl(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.assets.createSignedUrl(req.user!.workspaceId, id);
  }

  @Patch(':id')
  update(@Req() req: RequestWithUser, @Param('id') id: string, @Body() dto: UpdateAssetDto) {
    return this.assets.update(req.user!.workspaceId, id, dto ?? {});
  }

  @Delete(':id')
  remove(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.assets.softDelete(req.user!.workspaceId, id);
  }
}
