import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { AuthService } from './auth.service';
import { LoginDto, PasswordResetConfirmDto, PasswordResetRequestDto, RegisterDto } from './dto';
import { RequestWithUser, SessionGuard } from './guards';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('register')
  async register(@Body() dto: RegisterDto) {
    return this.auth.register(dto.email, dto.password);
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto.email, dto.password);
    const secure = this.config.get<string>('NODE_ENV') === 'production';
    res.cookie('mv_session', result.token, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      maxAge: (this.config.get<number>('sessionTtlSeconds') ?? 2592000) * 1000,
      path: '/',
    });
    return { user: result.user };
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async logout(@Req() req: RequestWithUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.['mv_session'] ?? '');
    res.clearCookie('mv_session', { path: '/' });
    return { ok: true };
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() req: RequestWithUser) {
    return req.user;
  }

  /** 完整个人资料（含 displayName / 状态 / 注册时间），供设置页展示。 */
  @Get('profile')
  @UseGuards(SessionGuard)
  async profile(@Req() req: RequestWithUser) {
    const user = await this.prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true, email: true, role: true, status: true,
        displayName: true, createdAt: true, lastLoginAt: true,
        workspace: { select: { id: true, name: true } },
      },
    });
    if (!user) throw new AppError(ErrorCode.NOT_FOUND, '用户不存在', 404);
    return user;
  }

  /** 修改显示名称。 */
  @Patch('profile')
  @UseGuards(SessionGuard)
  async updateProfile(@Req() req: RequestWithUser, @Body() dto: { displayName?: string }) {
    const name = typeof dto?.displayName === 'string' ? dto.displayName.trim() : '';
    if (name.length > 40) throw new AppError(ErrorCode.INVALID_INPUT, '显示名称不能超过 40 字', 400);
    const updated = await this.prisma.user.update({
      where: { id: req.user!.id },
      data: { displayName: name || null },
      select: { id: true, email: true, displayName: true },
    });
    return updated;
  }

  /** 账户注销申请：登记 30 天后物理清理的删除任务，账号先停用。 */
  @Post('delete-request')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async requestDeletion(@Req() req: RequestWithUser, @Body() dto: { reason?: string }) {
    const workspaceId = req.user!.workspaceId;
    const user = await this.prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) throw new AppError(ErrorCode.NOT_FOUND, '用户不存在', 404);
    const existing = await this.prisma.dataDeletionTask.findFirst({
      where: { workspaceId, targetType: 'WORKSPACE', status: 'PENDING' },
    });
    if (existing) {
      return { taskId: existing.id, scheduledAt: existing.scheduledAt, status: existing.status };
    }
    const task = await this.prisma.dataDeletionTask.create({
      data: {
        workspaceId,
        targetType: 'WORKSPACE',
        targetId: workspaceId,
        status: 'PENDING',
        scheduledAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      },
    });
    return { taskId: task.id, scheduledAt: task.scheduledAt, status: task.status, reason: dto?.reason ?? null };
  }

  @Post('password-reset/request')
  @HttpCode(200)
  async requestReset(@Body() dto: PasswordResetRequestDto) {
    return this.auth.requestPasswordReset(dto.email);
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  async confirmReset(@Body() dto: PasswordResetConfirmDto) {
    await this.auth.confirmPasswordReset(dto.token, dto.newPassword);
    return { ok: true };
  }
}
