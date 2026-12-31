import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AssistantUsageService {
  private readonly logger = new Logger(AssistantUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Counting must never break the conversation being counted. */
  record(data: Prisma.AssistantUsageUncheckedCreateInput): void {
    this.prisma.assistantUsage.create({ data }).catch((error: unknown) => {
      this.logger.error('Failed to record assistant usage', error instanceof Error ? error.stack : String(error));
    });
  }

  turnsToday(userId: string): Promise<number> {
    return this.prisma.assistantMessage.count({
      where: {
        role: 'USER',
        createdAt: { gt: new Date(Date.now() - 86_400_000) },
        conversation: { adminUserId: userId, kind: 'CHAT' },
      },
    });
  }

  async summary(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const [groups, failures, recent, turns] = await Promise.all([
      this.prisma.assistantUsage.groupBy({
        by: ['kind', 'model'],
        where: { createdAt: { gt: since } },
        _count: { _all: true },
        _sum: { inputTokens: true, cachedTokens: true, outputTokens: true, characters: true, audioSeconds: true },
        orderBy: { kind: 'asc' },
      }),
      this.prisma.assistantUsage.count({ where: { createdAt: { gt: since }, ok: false } }),
      this.prisma.$queryRaw<Array<{ day: Date; requests: bigint }>>`
        SELECT date_trunc('day', "createdAt") AS day, count(*) AS requests
        FROM assistant_usage WHERE "createdAt" > ${since} GROUP BY 1 ORDER BY 1 DESC LIMIT 90`,
      this.prisma.assistantMessage.count({
        where: { role: 'USER', createdAt: { gt: since }, conversation: { kind: 'CHAT' } },
      }),
    ]);
    return {
      days,
      turns,
      failures,
      byModel: groups.map((g) => ({
        kind: g.kind,
        model: g.model,
        requests: g._count._all,
        inputTokens: g._sum.inputTokens ?? 0,
        cachedTokens: g._sum.cachedTokens ?? 0,
        outputTokens: g._sum.outputTokens ?? 0,
        characters: g._sum.characters ?? 0,
        audioSeconds: Math.round(g._sum.audioSeconds ?? 0),
      })),
      byDay: recent.map((r) => ({ day: r.day.toISOString().slice(0, 10), requests: Number(r.requests) })),
    };
  }
}
