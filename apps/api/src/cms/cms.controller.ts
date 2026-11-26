import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CmsService } from './cms.service';
import { ListBlogsDto } from './dto';

/** 公开站点内容接口：无需登录，不挂 SessionGuard。 */
@ApiTags('public')
@Controller('public')
export class CmsController {
  constructor(private readonly cms: CmsService) {}

  @Get('blogs')
  blogs(@Query() query: ListBlogsDto) {
    return this.cms.listBlogs(query);
  }

  @Get('blogs/:slug')
  blog(@Param('slug') slug: string) {
    return this.cms.getBlog(slug);
  }

  @Get('faq')
  faq() {
    return this.cms.faq();
  }

  @Get('home-videos')
  homeVideos() {
    return this.cms.homeVideos();
  }

  @Get('site')
  site() {
    return this.cms.siteBrand();
  }

  @Get('legal')
  legal() {
    return this.cms.legalDocs();
  }

  @Get('health')
  health() {
    return this.cms.health();
  }
}
