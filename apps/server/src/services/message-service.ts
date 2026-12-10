import { AppError, assertStorable, execute, query } from '../db/pool.js';
import { newId, utcNow } from '../lib/crypto.js';

export interface MessageView {
  id: string;
  senderId: string;
  /** 是否系统发起 */
  isSystem: boolean;
  /** 是否是当前用户发的 */
  isMine: boolean;
  body: string;
  createdAt: string;
  readAt: string | null;
}

/** 断言当前用户是该候选的参与方，并返回双方 owner */
export async function assertCandidateParty(
  candidateId: string,
  userId: string,
): Promise<{ aOwner: string; bOwner: string }> {
  const row = await query<{
    a_owner: string;
    b_owner: string;
  }>(
    `SELECT ta.owner_id AS a_owner, tb.owner_id AS b_owner
     FROM candidates c
     JOIN persons pa ON pa.id = c.person_a_id
     JOIN persons pb ON pb.id = c.person_b_id
     JOIN trees ta ON ta.id = pa.tree_id
     JOIN trees tb ON tb.id = pb.tree_id
     WHERE c.id = ?`,
    [candidateId],
  );
  const r = row[0];
  if (!r) throw new AppError('NOT_FOUND', '候选不存在', 404);
  if (r.a_owner !== userId && r.b_owner !== userId) {
    throw new AppError('FORBIDDEN', '你不是这条候选的当事方，无法查看或发送消息', 403);
  }
  return { aOwner: r.a_owner, bOwner: r.b_owner };
}

export async function listMessages(
  candidateId: string,
  userId: string,
): Promise<MessageView[]> {
  await assertCandidateParty(candidateId, userId);

  const rows = await query<{
    id: string;
    sender_id: string;
    body: string;
    created_at: string;
    read_at: string | null;
  }>(
    `SELECT id, sender_id, body, created_at, read_at
     FROM messages WHERE candidate_id = ? ORDER BY created_at`,
    [candidateId],
  );

  return rows.map((r) => ({
    id: r.id,
    senderId: r.sender_id,
    isSystem: r.sender_id === 'system',
    isMine: r.sender_id === userId,
    body: r.body,
    createdAt: r.created_at,
    readAt: r.read_at,
  }));
}

export async function postMessage(
  candidateId: string,
  userId: string,
  rawBody: string,
): Promise<{ id: string }> {
  await assertCandidateParty(candidateId, userId);

  const body = (rawBody ?? '').trim();
  if (body.length === 0) throw new AppError('INVALID_BODY', '消息不能为空', 400);
  if (body.length > 1000) throw new AppError('INVALID_BODY', '消息不超过 1000 字', 400);
  assertStorable(body, '消息内容');

  const id = newId();
  await execute(
    `INSERT INTO messages (id, candidate_id, sender_id, body, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
    [id, candidateId, userId, body, utcNow()],
  );
  return { id };
}

/** 把对方发来的消息标记为已读 */
export async function markRead(candidateId: string, userId: string): Promise<void> {
  await assertCandidateParty(candidateId, userId);
  await execute(
    `UPDATE messages SET read_at = ?
     WHERE candidate_id = ? AND sender_id NOT IN (?, 'system') AND read_at IS NULL`,
    [utcNow(), candidateId, userId],
  );
}
