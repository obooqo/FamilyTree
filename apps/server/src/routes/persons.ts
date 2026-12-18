import type { FastifyPluginAsync } from 'fastify';
import type { Gender } from '@familytree/core';
import { query } from '../db/pool.js';
import { requireUser } from '../lib/auth.js';
import {
  deleteAvatar,
  parseAvatarDataUrl,
  photoUrlOf,
  readAvatar,
  saveAvatar,
} from '../lib/photo-storage.js';
import { onTreeChanged, onTreeTouched } from '../queue/match-queue.js';
import {
  collectDescendants,
  createPerson,
  findPersonRow,
  listByTree,
  softDeletePerson,
  toDomain,
  updatePerson,
  updatePersonPhotoKey,
} from '../repos/persons.js';
import type { PersonInput } from '../repos/persons.js';
import { listSpousesByTree } from '../repos/spouses.js';
import { assertCanRead, assertCanWrite } from '../repos/trees.js';
import { listChanges, logChange } from '../services/change-log.js';
import { identityOfPerson, membersOfIdentity } from '../services/identity-service.js';

export const personRoutes: FastifyPluginAsync = async (app) => {
  /** 树内人物列表（owner 视角含联系邮箱）；融合复制进来的人带上来源族谱名 */
  app.get<{ Params: { treeId: string } }>('/trees/:treeId/persons', async (req) => {
    const user = await requireUser(req);
    await assertCanRead(req.params.treeId, user.id);
    const rows = await listByTree(req.params.treeId);
    const spouseRows = await listSpousesByTree(req.params.treeId);
    const spousesOf = new Map<string, typeof spouseRows>();
    for (const s of spouseRows) {
      const arr = spousesOf.get(s.personId);
      if (arr) arr.push(s);
      else spousesOf.set(s.personId, [s]);
    }
    const treeRows = await query<{ id: string; title: string }>('SELECT id, title FROM trees');
    const titleOf = new Map(treeRows.map((t) => [t.id, t.title]));
    return rows.map((r) => {
      const origin = r.origin_tree_id ?? r.tree_id;
      return {
        id: r.id,
        name: r.name,
        birthYear: r.birth_year,
        birthMonth: r.birth_month,
        nativePlace: r.native_place,
        gender: r.gender,
        email: r.email,
        address: r.address,
        bio: r.bio,
        phone: r.phone,
        alive: r.is_alive !== 0,
        note: r.note,
        photoUrl: photoUrlOf(r.id, r.photo_key),
        originTreeId: origin,
        originTreeTitle: titleOf.get(origin) ?? '',
        fromOtherTree: origin !== r.tree_id,
        spouses: (spousesOf.get(r.id) ?? []).map((s) => ({
          id: s.id,
          name: s.name,
          birthYear: s.birthYear,
          nativePlace: s.nativePlace,
          gender: s.gender,
        })),
      };
    });
  });

  /** 新建人物，异步触发增量匹配 */
  app.post<{
    Params: { treeId: string };
    Body: Partial<PersonInput> & { gender?: Gender };
  }>('/trees/:treeId/persons', async (req, reply) => {
    const user = await requireUser(req);
    await assertCanWrite(req.params.treeId, user.id);

    const person = await createPerson(req.params.treeId, {
      name: req.body?.name ?? '',
      birthYear: Number(req.body?.birthYear),
      birthMonth:
        req.body?.birthMonth === undefined || req.body?.birthMonth === null
          ? null
          : Number(req.body.birthMonth),
      nativePlace: req.body?.nativePlace ?? '',
      gender: (req.body?.gender ?? 'unknown') as Gender,
      email: req.body?.email ?? null,
      address: req.body?.address ?? null,
      bio: req.body?.bio ?? null,
      phone: req.body?.phone ?? null,
      alive: req.body?.alive === undefined ? true : Boolean(req.body.alive),
      note: req.body?.note ?? null,
      spouses: req.body?.spouses ?? [],
    }, user.id);

    // 只比对新节点同块候选，不做全量重算
    await onTreeChanged(person.id);

    reply.code(201);
    return { ...person, photoUrl: null };
  });

  /** 更新人物，重建分块键后重新匹配 */
  app.put<{
    Params: { personId: string };
    Body: Partial<PersonInput> & { gender?: Gender };
  }>('/persons/:personId', async (req) => {
    const user = await requireUser(req);
    const existing = await findPersonRow(req.params.personId);
    if (!existing) {
      throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
    }
    await assertCanWrite(existing.tree_id, user.id);

    const person = await updatePerson(req.params.personId, {
      name: req.body?.name ?? existing.name,
      birthYear: Number(req.body?.birthYear ?? existing.birth_year),
      birthMonth:
        req.body?.birthMonth === undefined ? existing.birth_month : req.body.birthMonth,
      nativePlace: req.body?.nativePlace ?? existing.native_place,
      gender: (req.body?.gender ?? existing.gender) as Gender,
      email: req.body?.email ?? existing.email,
      address: req.body?.address === undefined ? existing.address : req.body.address,
      bio: req.body?.bio === undefined ? existing.bio : req.body.bio,
      phone: req.body?.phone === undefined ? existing.phone : req.body.phone,
      alive:
        req.body?.alive === undefined ? existing.is_alive !== 0 : Boolean(req.body.alive),
      note: req.body?.note ?? existing.note,
      spouses: req.body?.spouses,
    }, user.id);

    await onTreeChanged(person.id);
    return { ...person, photoUrl: photoUrlOf(person.id, existing.photo_key) };
  });

  /**
   * 删除人物（软删除，连带关系）。
   * ?cascade=1 时连下面整条支一起删（"这一支录错了"），否则只删他本人，
   * 子女会变成没有父辈的支头。
   */
  app.delete<{ Params: { personId: string }; Querystring: { cascade?: string } }>(
    '/persons/:personId',
    async (req) => {
      const user = await requireUser(req);
      const existing = await findPersonRow(req.params.personId);
      if (!existing) {
        throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
      }
      await assertCanWrite(existing.tree_id, user.id);

      const cascade = req.query?.cascade === '1' || req.query?.cascade === 'true';
      let deleted = 0;
      if (cascade) {
        const descendants = await collectDescendants(existing.tree_id, req.params.personId);
        for (const id of descendants) {
          await softDeletePerson(id, user.id);
          deleted += 1;
        }
      }
      await softDeletePerson(req.params.personId, user.id);
      deleted += 1;

      // 删人可能带走父辈，始祖要重算
      await onTreeTouched(existing.tree_id);
      return { ok: true, deleted };
    },
  );

  /** 人物详情 */
  app.get<{ Params: { personId: string } }>('/persons/:personId', async (req) => {
    const user = await requireUser(req);
    const row = await findPersonRow(req.params.personId);
    if (!row) {
      throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
    }
    await assertCanRead(row.tree_id, user.id);
    return { ...toDomain(row), photoUrl: photoUrlOf(row.id, row.photo_key) };
  });

  /** 上传/更换人物头像：客户端已裁成 240×240 JPEG，服务端校验后落盘 */
  app.put<{ Params: { personId: string }; Body: { image?: unknown } }>(
    '/persons/:personId/photo',
    async (req) => {
      const user = await requireUser(req);
      const row = await findPersonRow(req.params.personId);
      if (!row) {
        throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
      }
      await assertCanWrite(row.tree_id, user.id);

      const bytes = parseAvatarDataUrl(req.body?.image);
      const newKey = await saveAvatar(row.tree_id, row.id, bytes);
      try {
        await updatePersonPhotoKey(row.id, newKey);
      } catch (e) {
        await deleteAvatar(newKey);
        throw e;
      }
      const oldKey = row.photo_key;
      if (oldKey && oldKey !== newKey) await deleteAvatar(oldKey);
      await logChange({
        treeId: row.tree_id,
        personId: row.id,
        actorId: user.id,
        op: 'update',
        field: 'photo',
        oldValue: oldKey ? '有照片' : '无照片',
        newValue: '有照片',
      });
      return { ok: true, photoUrl: photoUrlOf(row.id, newKey) };
    },
  );

  /** 读取人物头像（需登录且有该树的读权限；<img> 同源请求自动带 cookie） */
  app.get<{ Params: { personId: string } }>('/persons/:personId/photo', async (req, reply) => {
    const user = await requireUser(req);
    const row = await findPersonRow(req.params.personId);
    if (!row) {
      throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
    }
    await assertCanRead(row.tree_id, user.id);
    const bytes = await readAvatar(row.photo_key);
    if (!bytes) {
      throw Object.assign(new Error('照片不存在'), { code: 'PHOTO_NOT_FOUND', statusCode: 404 });
    }
    // URL 带版本参数，换图即换 URL；私人图片只允许浏览器私有缓存
    reply.header('Cache-Control', 'private, max-age=86400');
    reply.type('image/jpeg');
    return reply.send(bytes);
  });

  /** 移除人物头像（清空 photo_key 并删除文件） */
  app.delete<{ Params: { personId: string } }>('/persons/:personId/photo', async (req) => {
    const user = await requireUser(req);
    const row = await findPersonRow(req.params.personId);
    if (!row) {
      throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
    }
    await assertCanWrite(row.tree_id, user.id);
    const oldKey = row.photo_key;
    if (oldKey) {
      await updatePersonPhotoKey(row.id, null);
      await deleteAvatar(oldKey);
      await logChange({
        treeId: row.tree_id,
        personId: row.id,
        actorId: user.id,
        op: 'update',
        field: 'photo',
        oldValue: '有照片',
        newValue: '无照片',
      });
    }
    return { ok: true };
  });

  /** 同一人的其他分身：这个人在别的族谱里也有记录时列出来 */
  app.get<{ Params: { personId: string } }>('/persons/:personId/identity', async (req) => {
    const user = await requireUser(req);
    const row = await findPersonRow(req.params.personId);
    if (!row) {
      throw Object.assign(new Error('人物不存在'), { code: 'NOT_FOUND', statusCode: 404 });
    }
    await assertCanRead(row.tree_id, user.id);
    const identityId = await identityOfPerson(req.params.personId);
    if (!identityId) return { identityId: null, members: [] };
    return { identityId, members: await membersOfIdentity(identityId) };
  });

  /** 族谱变更记录：谁、什么时候、改了什么 */
  app.get<{
    Params: { treeId: string };
    Querystring: { limit?: string };
  }>('/trees/:treeId/changes', async (req) => {
    const user = await requireUser(req);
    await assertCanRead(req.params.treeId, user.id);
    return listChanges(req.params.treeId, Number(req.query.limit ?? 100));
  });
};
