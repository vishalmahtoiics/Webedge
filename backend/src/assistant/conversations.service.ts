import { Injectable } from '@nestjs/common';
import type { AssistantConversation, AssistantConversationKind, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { notFound } from '../common/errors';
import type { Principal } from '../common/principal';
import { AssistantHub } from './live/hub';

export type ActionNote = { name: string; summary: string; outcome: 'done' | 'failed' | 'declined' };

/**
 * Conversations, transcripts and memories.
 *
 * Every query carries the owner's id from the session. Another person's
 * conversation is not found, for staff with every permission as well: managing
 * the assistant is not a reason to read what a colleague said to it.
 */
@Injectable()
export class AssistantConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: AssistantHub,
  ) {}

  async list(principal: Principal, query: { kind?: AssistantConversationKind; search?: string; skip?: number; take?: number }) {
    const where: Prisma.AssistantConversationWhereInput = {
      adminUserId: principal.userId,
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' } },
              { messages: { some: { content: { contains: query.search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };
    const skip = query.skip ?? 0;
    const take = Math.min(query.take ?? 30, 100);
    const [total, items] = await Promise.all([
      this.prisma.assistantConversation.count({ where }),
      this.prisma.assistantConversation.findMany({
        where,
        orderBy: { lastMessageAt: 'desc' },
        skip,
        take,
        include: { device: { select: { name: true } }, _count: { select: { messages: true } } },
      }),
    ]);
    return {
      total,
      skip,
      take,
      items: items.map(({ device, _count, adminUserId: _owner, ...c }) => ({
        ...c,
        deviceName: device?.name ?? null,
        messageCount: _count.messages,
      })),
    };
  }

  /** The newest page first in time order, so a client can page backwards. */
  async read(principal: Principal, id: string, query: { before?: string; take?: number }) {
    const { adminUserId: _owner, ...conversation } = await this.owned(principal, id);
    const take = Math.min(query.take ?? 100, 200);
    const rows = await this.prisma.assistantMessage.findMany({
      where: { conversationId: id, ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: take + 1,
    });
    return { conversation, hasMore: rows.length > take, messages: rows.slice(0, take).reverse() };
  }

  async owned(principal: Principal, id: string): Promise<AssistantConversation> {
    const row = await this.prisma.assistantConversation.findFirst({ where: { id, adminUserId: principal.userId } });
    if (!row) throw notFound('conversation');
    return row;
  }

  async create(
    principal: Principal,
    data: { kind: AssistantConversationKind; title: string; deviceId?: string; consentAt?: Date },
  ): Promise<AssistantConversation> {
    return this.prisma.assistantConversation.create({ data: { ...data, adminUserId: principal.userId } });
  }

  async addMessage(principal: Principal, data: Prisma.AssistantMessageUncheckedCreateInput) {
    const [message] = await this.prisma.$transaction([
      this.prisma.assistantMessage.create({ data }),
      this.prisma.assistantConversation.update({
        where: { id: data.conversationId },
        data: { lastMessageAt: new Date() },
      }),
    ]);
    this.hub.toOwner(principal.userId, { type: 'message.saved', message });
    return message;
  }

  /** Cuts a reply down to what the person let it say. */
  async interrupt(principal: Principal, messageId: string, heard: string): Promise<void> {
    const message = await this.prisma.assistantMessage.update({
      where: { id: messageId },
      data: { content: heard, interrupted: true },
    });
    this.hub.toOwner(principal.userId, { type: 'message.saved', message });
  }

  async rename(principal: Principal, id: string, title: string): Promise<void> {
    await this.owned(principal, id);
    await this.prisma.assistantConversation.update({ where: { id }, data: { title } });
    this.changed(principal, id);
  }

  async remove(principal: Principal, id: string): Promise<void> {
    await this.owned(principal, id);
    await this.prisma.assistantConversation.delete({ where: { id } });
    this.hub.toOwner(principal.userId, { type: 'conversation.deleted', id });
  }

  async removeAll(principal: Principal, kind?: AssistantConversationKind): Promise<{ deleted: number }> {
    const { count } = await this.prisma.assistantConversation.deleteMany({
      where: { adminUserId: principal.userId, ...(kind ? { kind } : {}) },
    });
    this.hub.toOwner(principal.userId, { type: 'conversation.deleted', id: null });
    return { deleted: count };
  }

  changed(principal: Principal, id: string): void {
    this.hub.toOwner(principal.userId, { type: 'conversation.changed', id });
  }

  // ── Memory ──

  memories(userId: string, take = 100) {
    return this.prisma.assistantMemory.findMany({
      where: { adminUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(take, 200),
      select: { id: true, content: true, createdAt: true },
    });
  }

  async remember(userId: string, content: string): Promise<void> {
    await this.prisma.assistantMemory.create({ data: { adminUserId: userId, content } });
  }

  async forget(principal: Principal, id: string): Promise<void> {
    const { count } = await this.prisma.assistantMemory.deleteMany({ where: { id, adminUserId: principal.userId } });
    if (count === 0) throw notFound('memory');
  }

  async search(userId: string, query: string, exceptConversationId: string) {
    const rows = await this.prisma.assistantMessage.findMany({
      where: {
        content: { contains: query, mode: 'insensitive' },
        conversationId: { not: exceptConversationId },
        conversation: { adminUserId: userId, kind: 'CHAT' },
      },
      orderBy: { createdAt: 'desc' },
      take: 12,
      include: { conversation: { select: { title: true } } },
    });
    return rows.map((r) => ({
      when: r.createdAt.toISOString().slice(0, 10),
      conversation: r.conversation.title,
      who: r.role === 'USER' ? 'them' : 'you',
      text: r.content.slice(0, 400),
    }));
  }
}
