import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { RequestWithUser, RolesGuard, SessionGuard } from '../auth/guards';
import { Roles } from '../auth/roles';
import { AdminService } from './admin.service';
import {
  AdjustCreditsDto,
  ConfirmManualDto,
  CreateAdminDto,
  CreateBlogDto,
  CreateCreditPackDto,
  CreateDeletionDto,
  CreateMediaUploadDto,
  CreateModelDto,
  CreatePlanDto,
  CreateSkillDto,
  DeleteOssObjectDto,
  ListAdminProjectsQueryDto,
  ListAuditLogsQueryDto,
  ListOssObjectsQueryDto,
  ListOrdersQueryDto,
  ListQueryDto,
  PutConfigValueDto,
  PutPaymentConfigDto,
  PutSiteSettingDto,
  RefundDto,
  SaveHomeVideosDto,
  SaveSkillDemoDto,
  UpdateAdminDto,
  UpdateBlogDto,
  UpdateCreditPackDto,
  UpdateModelDto,
  UpdateModelRoutingDto,
  UpdateModelStatusDto,
  UpdatePlanDto,
  PreviewSkillDto,
  UpdateSkillDto,
  UpdateSkillStatusDto,
  UpdateUserStatusDto,
} from './dto';

@ApiTags('admin')
@Controller('admin')
@UseGuards(SessionGuard, RolesGuard)
@Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN, Role.AUDITOR)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  // 概览 ---------------------------------------------------------------------
  @Get('dashboard')
  dashboard() {
    return this.admin.dashboard();
  }

  // 管理员账号 ---------------------------------------------------------------
  @Get('admins')
  listAdmins() {
    return this.admin.listAdmins();
  }

  @Post('admins')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createAdmin(@Body() dto: CreateAdminDto, @Req() req: RequestWithUser) {
    return this.admin.createAdmin(dto, req.user);
  }

  @Patch('admins/:id')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateAdmin(
    @Param('id') id: string,
    @Body() dto: UpdateAdminDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateAdmin(id, dto, req.user);
  }

  @Delete('admins/:id')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  deleteAdmin(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.deleteAdmin(id, req.user);
  }

  // 用户账户 -----------------------------------------------------------------
  @Get('users')
  listUsers(@Query() query: ListQueryDto) {
    return this.admin.listUsers(query);
  }

  @Get('users/:id/audit')
  listUserAudit(@Param('id') id: string, @Query() query: ListQueryDto) {
    return this.admin.listUserAudit(id, query);
  }

  @Get('users/:id')
  getUser(@Param('id') id: string) {
    return this.admin.getUser(id);
  }

  @Patch('users/:id/status')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateUserStatus(
    @Param('id') id: string,
    @Body() dto: UpdateUserStatusDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateUserStatus(id, dto, req.user);
  }

  @Post('users/:id/credits')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  adjustUserCredits(
    @Param('id') id: string,
    @Body() dto: AdjustCreditsDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.adjustUserCredits(id, dto, req.user);
  }

  // 套餐 ---------------------------------------------------------------------
  @Get('plans')
  listPlans() {
    return this.admin.listPlans();
  }

  @Post('plans')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createPlan(@Body() dto: CreatePlanDto, @Req() req: RequestWithUser) {
    return this.admin.createPlan(dto, req.user);
  }

  @Patch('plans/:id')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updatePlan(@Param('id') id: string, @Body() dto: UpdatePlanDto, @Req() req: RequestWithUser) {
    return this.admin.updatePlan(id, dto, req.user);
  }

  @Post('plans/:id/publish')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  publishPlan(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.publishPlan(id, req.user);
  }

  @Post('plans/:id/retire')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  retirePlan(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.retirePlan(id, req.user);
  }

  @Delete('plans/:id/tiers/:tierId')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  deletePlanTier(
    @Param('id') id: string,
    @Param('tierId') tierId: string,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.deletePlanTier(id, tierId, req.user);
  }

  // 积分包 -------------------------------------------------------------------
  @Get('credit-packs')
  listCreditPacks() {
    return this.admin.listCreditPacks();
  }

  @Post('credit-packs')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createCreditPack(@Body() dto: CreateCreditPackDto, @Req() req: RequestWithUser) {
    return this.admin.createCreditPack(dto, req.user);
  }

  @Patch('credit-packs/:id')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateCreditPack(
    @Param('id') id: string,
    @Body() dto: UpdateCreditPackDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateCreditPack(id, dto, req.user);
  }

  @Delete('credit-packs/:id')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  deleteCreditPack(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.deleteCreditPack(id, req.user);
  }

  // 订单与核账 ---------------------------------------------------------------
  @Get('orders')
  listOrders(@Query() query: ListOrdersQueryDto) {
    return this.admin.listOrders(query);
  }

  @Get('orders/:id')
  getOrder(@Param('id') id: string) {
    return this.admin.getOrder(id);
  }

  @Post('orders/:id/confirm-manual')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  confirmManualOrder(
    @Param('id') id: string,
    @Body() dto: ConfirmManualDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.confirmManualOrder(id, dto, req.user);
  }

  @Post('orders/:id/refund')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN)
  refundOrder(
    @Param('id') id: string,
    @Body() dto: RefundDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.refundOrder(id, dto, req.user);
  }

  // 支付配置 -----------------------------------------------------------------
  @Get('payment-configs')
  listPaymentConfigs() {
    return this.admin.listPaymentConfigs();
  }

  @Put('payment-configs/:provider')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  putPaymentConfig(
    @Param('provider') provider: string,
    @Body() dto: PutPaymentConfigDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.putPaymentConfig(provider, dto, req.user);
  }

  // 积分规则 -----------------------------------------------------------------
  @Get('credit-rules')
  listCreditRules() {
    return this.admin.listCreditRules();
  }

  @Put('credit-rules/:key')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  putCreditRule(
    @Param('key') key: string,
    @Body() dto: PutConfigValueDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.putCreditRule(key, dto, req.user);
  }

  // 模型配置 -----------------------------------------------------------------
  @Get('models')
  listModels() {
    return this.admin.listModels();
  }

  @Post('models')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createModel(@Body() dto: CreateModelDto, @Req() req: RequestWithUser) {
    return this.admin.createModel(dto, req.user);
  }

  @Patch('models/:id/status')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateModelStatus(
    @Param('id') id: string,
    @Body() dto: UpdateModelStatusDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateModelStatus(id, dto, req.user);
  }

  @Patch('models/:id')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateModel(
    @Param('id') id: string,
    @Body() dto: UpdateModelDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateModel(id, dto, req.user);
  }

  @Get('models/routing')
  getModelRouting() {
    return this.admin.getModelRouting();
  }

  @Put('models/routing')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateModelRouting(@Body() dto: UpdateModelRoutingDto, @Req() req: RequestWithUser) {
    return this.admin.updateModelRouting(dto, req.user);
  }

  @Post('models/:id/test')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  testModel(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.testModel(id, req.user);
  }

  // 演示视频 -----------------------------------------------------------------
  @Post('media/upload-authorization')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createMediaUpload(@Body() dto: CreateMediaUploadDto) {
    return this.admin.createMediaUpload(dto);
  }

  @Get('skills/demos')
  listSkillDemos() {
    return this.admin.listSkillDemos();
  }

  @Put('skills/demos')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  saveSkillDemo(@Body() dto: SaveSkillDemoDto, @Req() req: RequestWithUser) {
    return this.admin.saveSkillDemo(dto, req.user);
  }

  @Get('home-videos')
  listHomeVideos() {
    return this.admin.listHomeVideos();
  }

  @Put('home-videos')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  saveHomeVideos(@Body() dto: SaveHomeVideosDto, @Req() req: RequestWithUser) {
    return this.admin.saveHomeVideos(dto, req.user);
  }

  // Skills -------------------------------------------------------------------
  @Get('skills')
  listSkills() {
    return this.admin.listSkills();
  }

  @Post('skills')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createSkill(@Body() dto: CreateSkillDto, @Req() req: RequestWithUser) {
    return this.admin.createSkill(dto, req.user);
  }

  @Patch('skills/:id')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateSkill(
    @Param('id') id: string,
    @Body() dto: UpdateSkillDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateSkill(id, dto, req.user);
  }

  @Post('skills/preview')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  previewSkill(@Body() dto: PreviewSkillDto, @Req() req: RequestWithUser) {
    return this.admin.previewSkill(dto, req.user);
  }

  @Post('skills/:id/publish')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  publishSkill(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.publishSkill(id, req.user);
  }

  @Patch('skills/:id/status')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateSkillStatus(
    @Param('id') id: string,
    @Body() dto: UpdateSkillStatusDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateSkillStatus(id, dto, req.user);
  }

  @Delete('skills/:id')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  deleteSkill(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.deleteSkill(id, req.user);
  }

  // OSS / 站点设置 -----------------------------------------------------------
  @Get('site-settings')
  listSiteSettings() {
    return this.admin.listSiteSettings();
  }

  @Put('site-settings/:key')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  putSiteSetting(
    @Param('key') key: string,
    @Body() dto: PutSiteSettingDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.putSiteSetting(key, dto, req.user);
  }

  // Blog 管理 ----------------------------------------------------------------
  @Get('blogs')
  listBlogs(@Query() query: ListQueryDto) {
    return this.admin.listBlogs(query);
  }

  @Post('blogs')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createBlog(@Body() dto: CreateBlogDto, @Req() req: RequestWithUser) {
    return this.admin.createBlog(dto, req.user);
  }

  @Patch('blogs/:id')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  updateBlog(
    @Param('id') id: string,
    @Body() dto: UpdateBlogDto,
    @Req() req: RequestWithUser,
  ) {
    return this.admin.updateBlog(id, dto, req.user);
  }

  @Post('blogs/:id/publish')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  publishBlog(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.publishBlog(id, req.user);
  }

  @Post('blogs/:id/offline')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  offlineBlog(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.offlineBlog(id, req.user);
  }

  @Delete('blogs/:id')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  deleteBlog(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.admin.deleteBlog(id, req.user);
  }

  // 审计日志 -----------------------------------------------------------------
  @Get('audit-logs')
  listAuditLogs(@Query() query: ListAuditLogsQueryDto) {
    return this.admin.listAuditLogs(query);
  }

  // 数据删除 -----------------------------------------------------------------
  @Get('deletions')
  listDeletions(@Query() query: ListQueryDto) {
    return this.admin.listDeletions(query);
  }

  @Post('deletions')
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  createDeletion(@Body() dto: CreateDeletionDto, @Req() req: RequestWithUser) {
    return this.admin.createDeletion(dto, req.user);
  }

  // 项目监控 -----------------------------------------------------------------
  @Get('projects')
  listProjects(@Query() query: ListAdminProjectsQueryDto) {
    return this.admin.listAdminProjects(query);
  }

  @Get('projects/:id')
  getProject(@Param('id') id: string) {
    return this.admin.getAdminProject(id);
  }

  // OSS 文件管理 -------------------------------------------------------------
  @Get('oss/objects')
  listOssObjects(@Query() query: ListOssObjectsQueryDto) {
    return this.admin.listOssObjects(query.prefix ?? '', query.marker ?? '', Number(query.maxKeys) || 50);
  }

  @Delete('oss/objects')
  @HttpCode(200)
  @Roles(Role.SUPER_ADMIN, Role.OPS_ADMIN)
  deleteOssObject(@Body() dto: DeleteOssObjectDto, @Req() req: RequestWithUser) {
    return this.admin.deleteOssObject(dto.objectKey, req.user);
  }
}
