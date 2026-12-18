import type { FastifyPluginAsync } from 'fastify';
import { queryOne } from '../db/pool.js';
import { hit, retryAfterSeconds } from '../lib/rate-limit.js';
import { listByTree as listPersonsByTree } from '../repos/persons.js';
import { listByTree as listRelationsByTree } from '../repos/relations.js';
import { listSpousesByTree } from '../repos/spouses.js';
import { findActiveShareByToken } from '../repos/tree-shares.js';
import { AppError } from '../db/pool.js';

/** 分享视图允许出现的字段：只读、公开投影，不含电话/住址/邮箱/简介/备注等隐私信息 */
function publicPerson(row: {
  id: string;
  name: string;
  birth_year: number;
  birth_month: number | null;
  native_place: string;
  gender: string;
  is_alive: number;
}) {
  return {
    id: row.id,
    name: row.name,
    birthYear: row.birth_year,
    birthMonth: row.birth_month,
    nativePlace: row.native_place,
    gender: row.gender,
    alive: row.is_alive !== 0,
  };
}

/**
 * 只读分享：拿到分享链接的人无需登录即可查看这棵树。
 * 只暴露公开投影（姓名、生卒年、籍贯、性别、在世、配偶、亲属关系），
 * 电话/住址/邮箱/简介/备注/变更记录一律不出。
 */
export const shareRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { token: string } }>('/share/:token', async (req) => {
    const key = `share:ip:${req.ip}`;
    if (!hit(key, 120, 10 * 60_000)) {
      const s = retryAfterSeconds(key);
      throw new AppError('RATE_LIMITED', `访问太频繁，请 ${Math.ceil(s / 60)} 分钟后再试`, 429);
    }

    const share = await findActiveShareByToken(req.params.token);
    if (!share) {
      throw new AppError('SHARE_NOT_FOUND', '分享链接不存在或已失效', 404);
    }

    const tree = await queryOne<{ id: string; title: string }>(
      'SELECT id, title FROM trees WHERE id = ?',
      [share.tree_id],
    );
    if (!tree) {
      throw new AppError('SHARE_NOT_FOUND', '分享链接不存在或已失效', 404);
    }

    const [persons, relations, spouseRows] = await Promise.all([
      listPersonsByTree(tree.id),
      listRelationsByTree(tree.id),
      listSpousesByTree(tree.id),
    ]);

    const spousesOf = new Map<string, typeof spouseRows>();
    for (const s of spouseRows) {
      const arr = spousesOf.get(s.personId);
      if (arr) arr.push(s);
      else spousesOf.set(s.personId, [s]);
    }

    return {
      tree: { title: tree.title },
      persons: persons.map((r) => ({
        ...publicPerson(r),
        spouses: (spousesOf.get(r.id) ?? []).map((s) => ({
          id: s.id,
          name: s.name,
          birthYear: s.birthYear,
          nativePlace: s.nativePlace,
          gender: s.gender,
        })),
      })),
      relations: relations.map((r) => ({
        id: r.id,
        aId: r.a_id,
        bId: r.b_id,
        kind: r.kind,
      })),
    };
  });
};