import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config.js';
import { queryOne } from '../db/pool.js';
import { computeCandidates } from '../services/matching-service.js';
import { refreshTreeRoot } from '../services/root-service.js';
import { scanTreeLinks } from '../services/tree-link-service.js';

export const QUEUE_NAME = 'matching';

export interface MatchJobData {
  sourcePersonId: string | null;
}

/**
 * 匹配队列。只服务于显式的"寻找族人"（见 match-run-service），
 * 人物增删改不再自动触发全库比对。
 *
 * - 配置 REDIS_URL：BullMQ 异步跑
 * - 未配置：同步跑
 */
const redisAvailable = config.redisUrl !== '';

type QueueLike = Pick<Queue<MatchJobData>, 'add'>;

let queue: QueueLike | null = null;

if (redisAvailable) {
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  queue = new Queue<MatchJobData>(QUEUE_NAME, { connection });
}

export function startMatchWorker(): Worker<MatchJobData> | null {
  if (!redisAvailable) {
    console.log('未配置 REDIS_URL，匹配任务改为同步执行');
    return null;
  }
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  return new Worker<MatchJobData>(
    QUEUE_NAME,
    async () => {
      const result = await computeCandidates(60, null);
      return { candidateCount: result.candidateCount };
    },
    { connection },
  );
}

/**
 * 树上发生变动后的即时维护：重算始祖 + 推给关联树。
 * 注意这里**不跑匹配**——匹配改成用户手动点"寻找族人"。
 */
export async function onTreeTouched(treeId: string | null): Promise<void> {
  if (!treeId) return;
  await refreshTreeRoot(treeId);
  await scanTreeLinks(treeId);
}

/** 按人物定位其所属树，再做维护 */
export async function onTreeChanged(sourcePersonId: string | null): Promise<void> {
  if (!sourcePersonId) return;
  const row = await queryOne<{ tree_id: string }>(
    'SELECT tree_id FROM persons WHERE id = ?',
    [sourcePersonId],
  );
  await onTreeTouched(row?.tree_id ?? null);
}
