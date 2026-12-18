import { useState } from 'react';
import type { PersonDto, PersonInput, SpouseInput } from '../api.js';
import PersonPhotoSlot from './PersonPhotoSlot.js';

interface PersonFormProps {
  initial?: PersonDto | null;
  onSubmit: (data: PersonInput) => Promise<void>;
  onCancel: () => void;
}

interface SpouseDraft {
  name: string;
  birthYear: string;
  nativePlace: string;
  gender: NonNullable<SpouseInput['gender']>;
}

export default function PersonForm({ initial, onSubmit, onCancel }: PersonFormProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [birthYear, setBirthYear] = useState(String(initial?.birthYear ?? ''));
  const [birthMonth, setBirthMonth] = useState(
    initial?.birthMonth === null || initial?.birthMonth === undefined
      ? ''
      : String(initial.birthMonth),
  );
  const [nativePlace, setCity] = useState(initial?.nativePlace ?? '');
  // 不预设父亲或母亲：默认「未填」，由录入者按这一位是男是女自己选
  const [gender, setGender] = useState<PersonDto['gender']>(initial?.gender ?? 'unknown');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [bio, setBio] = useState(initial?.bio ?? '');
  const [alive, setAlive] = useState(initial?.alive ?? true);
  const [note, setNote] = useState(initial?.note ?? '');
  const [spouses, setSpouses] = useState<SpouseDraft[]>(
    (initial?.spouses ?? []).map((s) => ({
      name: s.name,
      birthYear: s.birthYear === null || s.birthYear === undefined ? '' : String(s.birthYear),
      nativePlace: s.nativePlace ?? '',
      gender: s.gender ?? 'unknown',
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setSpouse = (i: number, patch: Partial<SpouseDraft>): void => {
    setSpouses((arr) => arr.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  };

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const spouseList: SpouseInput[] = spouses
        .filter((s) => s.name.trim() !== '')
        .map((s) => ({
          name: s.name.trim(),
          birthYear: s.birthYear === '' ? null : Number(s.birthYear),
          nativePlace: s.nativePlace.trim() === '' ? null : s.nativePlace.trim(),
          gender: s.gender,
        }));
      await onSubmit({
        name: name.trim(),
        birthYear: Number(birthYear),
        birthMonth: birthMonth === '' ? null : Number(birthMonth),
        nativePlace: nativePlace.trim(),
        gender,
        email: email.trim() === '' ? null : email.trim(),
        address: address.trim() === '' ? null : address.trim(),
        phone: phone.trim() === '' ? null : phone.trim(),
        bio: bio.trim() === '' ? null : bio.trim(),
        alive,
        note: note.trim() === '' ? null : note.trim(),
        spouses: spouseList,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const field = 'mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-blue-400';
  const spouseField = 'rounded-md border border-slate-300 px-2 py-1 text-xs outline-none focus:border-blue-400';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 rounded-md border border-slate-200 bg-slate-50 p-2">
        <PersonPhotoSlot person={initial ?? null} />
        <div className="min-w-0 text-[11px] leading-relaxed text-slate-500">
          <div className="text-xs font-medium text-slate-700">人物照片</div>
          <div>{initial ? '照片在详情页上传或更换' : '先保存人物，再上传头像'}</div>
        </div>
      </div>

      <label className="block text-xs text-slate-600">
        姓名 <span className="text-red-500">*</span>
        <input value={name} onChange={(e) => setName(e.target.value)} className={field} />
      </label>

      <div className="flex gap-2">
        <label className="block flex-1 text-xs text-slate-600">
          出生年 <span className="text-red-500">*</span>
          <input
            value={birthYear}
            onChange={(e) => setBirthYear(e.target.value.replace(/\D/g, ''))}
            placeholder="1967"
            className={field}
          />
        </label>
        <label className="block w-24 text-xs text-slate-600">
          月
          <input
            value={birthMonth}
            onChange={(e) => setBirthMonth(e.target.value.replace(/\D/g, ''))}
            placeholder="选填"
            className={field}
          />
        </label>
      </div>

      <label className="block text-xs text-slate-600">
        籍贯 <span className="text-red-500">*</span>
        <input value={nativePlace} onChange={(e) => setCity(e.target.value)} placeholder="成都" className={field} />
      </label>

      <label className="block text-xs text-slate-600">
        性别 <span className="text-red-500">*</span>
        <select
          value={gender}
          onChange={(e) => setGender(e.target.value as PersonDto['gender'])}
          className={field}
        >
          <option value="male">男</option>
          <option value="female">女</option>
          <option value="unknown">未知</option>
        </select>
      </label>

      <div className="block text-xs text-slate-600">
        状态
        <div className="mt-1 flex gap-2">
          {[
            { v: true, label: '在世' },
            { v: false, label: '离世' },
          ].map((o) => (
            <button
              key={String(o.v)}
              type="button"
              onClick={() => setAlive(o.v)}
              className={
                'flex-1 rounded-md border py-1.5 text-sm transition ' +
                (alive === o.v
                  ? 'border-blue-500 bg-blue-50 font-medium text-blue-700'
                  : 'border-slate-300 text-slate-600 hover:bg-slate-50')
              }
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="block text-xs text-slate-600">
        <div className="flex items-center justify-between">
          <span>配偶（选填，可多位）</span>
          <button
            type="button"
            onClick={() => setSpouses((arr) => [...arr, { name: '', birthYear: '', nativePlace: '', gender: 'unknown' }])}
            className="font-medium text-blue-600 hover:text-blue-700"
          >
            + 添加配偶
          </button>
        </div>
        {spouses.length === 0 && (
          <p className="mt-1 text-[11px] text-slate-400">没有配偶就留空</p>
        )}
        {spouses.map((s, i) => (
          <div key={i} className="mt-1.5 rounded-md border border-slate-200 bg-slate-50 p-1.5">
            <div className="flex items-center gap-1.5">
              <input
                value={s.name}
                onChange={(e) => setSpouse(i, { name: e.target.value })}
                placeholder="姓名"
                className={`${spouseField} min-w-0 flex-1`}
              />
              <select
                value={s.gender}
                onChange={(e) => setSpouse(i, { gender: e.target.value as SpouseDraft['gender'] })}
                className={`${spouseField} w-[4.2rem]`}
              >
                <option value="male">男</option>
                <option value="female">女</option>
                <option value="unknown">未知</option>
              </select>
              <button
                type="button"
                title="删除这位配偶"
                onClick={() => setSpouses((arr) => arr.filter((_, j) => j !== i))}
                className="shrink-0 px-1 text-slate-400 hover:text-red-600"
              >
                ×
              </button>
            </div>
            <div className="mt-1 flex items-center gap-1.5">
              <input
                value={s.birthYear}
                onChange={(e) => setSpouse(i, { birthYear: e.target.value.replace(/\D/g, '') })}
                placeholder="出生年"
                className={`${spouseField} min-w-0 flex-1`}
              />
              <input
                value={s.nativePlace}
                onChange={(e) => setSpouse(i, { nativePlace: e.target.value })}
                placeholder="籍贯"
                className={`${spouseField} min-w-0 flex-1`}
              />
            </div>
          </div>
        ))}
      </div>

      <label className="block text-xs text-slate-600">
        联系邮箱（仅自己可见，不会出现在公开视图）
        <input value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
      </label>

      <label className="block text-xs text-slate-600">
        联系电话（选填，仅自己可见）
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="138xxxx0000"
          className={field}
        />
      </label>

      <label className="block text-xs text-slate-600">
        详细地址（选填，仅自己可见，可写到门牌）
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="成都市武侯区xx路x号"
          className={field}
        />
      </label>

      <label className="block text-xs text-slate-600">
        个人简介（选填）
        <textarea
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          rows={3}
          placeholder="生平、职业、主要经历…"
          className={field}
        />
      </label>

      <label className="block text-xs text-slate-600">
        备注
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          className={field}
        />
      </label>

      {error && <p className="text-xs text-red-600">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => void submit()}
          className="flex-1 rounded-md bg-blue-600 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? '保存中…' : '保存'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-slate-300 px-4 py-1.5 text-sm text-slate-600"
        >
          取消
        </button>
      </div>
    </div>
  );
}
