/**
 * Site media: only an administrator adds or removes a picture for the public pages; nothing else gets in (wrong kind, odd or folder-like name, another bucket); nobody overwrites one;
 * anyone can still see what is published. Synthetic people; throwaway database only. The throwaway database's storage schema is a stand-in (no policies, no grants), so the test turns
 * row security on and gives the signed-in role the same table rights Supabase gives it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, connect, mkParticipant, RUN } from "./helpers";

let c: pg.Client; let ADM: string; let CAND: string;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const put = (u: string | null, name: string, bucket = "site-media", role = "authenticated") =>
  as(u, `insert into storage.objects(bucket_id, name, owner) values ('${bucket}', '${name}', ${u ? `'${u}'` : "null"})`, role);
const n = (suffix: string) => `${RUN}-${suffix}`;

beforeAll(async () => {
  c = await connect();
  await c.query(`alter table storage.objects enable row level security; grant select, insert, update, delete on storage.objects to authenticated; grant select on storage.objects to anon; grant select on storage.buckets to anon, authenticated`);
  await c.query(readFileSync(new URL("../../../supabase/migrations/20270258000000_site_media.sql", import.meta.url), "utf8"));
  ADM = await mkParticipant(c, "media-adm", "admin"); CAND = await mkParticipant(c, "media-cand");
});
afterAll(async () => { await c.query(`delete from storage.objects where bucket_id = 'site-media' and name like '${RUN}-%'`).catch(() => {}); await c.end(); });

describe("the bucket", () => {
  it("is public, small and picture-only, and has no vector files", async () => {
    const b = (await c.query(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'site-media'`)).rows[0];
    expect(b.public).toBe(true);
    expect(Number(b.file_size_limit)).toBe(5242880);
    expect([...b.allowed_mime_types].sort()).toEqual(["image/gif", "image/jpeg", "image/png", "image/webp"]);
    expect(b.allowed_mime_types).not.toContain("image/svg+xml");
  });
});

describe("who may add and remove a picture", () => {
  it("an administrator adds one, with a plain name and a picture extension", async () => {
    for (const ext of ["png", "jpg", "jpeg", "gif", "webp", "PNG"]) expect((await put(ADM, n(`ok.${ext}`))).msg, ext).toBe("ok");
  });
  it("nobody else can: a participant, a visitor", async () => {
    expect((await put(CAND, n("cand.png"))).msg).toMatch(/row-level security|permission denied/);
    expect((await put(null, n("anon.png"), "site-media", "anon")).msg).toMatch(/row-level security|permission denied/);
  });
  it("only pictures with plain names: no folders, no dots at the start, no other kinds, no long names", async () => {
    for (const bad of [`../${n("x.png")}`, `folder/${n("x.png")}`, `.${n("x.png")}`, n("x.svg"), n("x.html"), n("x.png.exe"), n("x"), n("sp ace.png"), "a".repeat(130) + ".png"])
      expect((await put(ADM, bad)).msg, bad).toMatch(/row-level security/);
  });
  it("only into this bucket", async () => {
    expect((await put(ADM, n("elsewhere.png"), "avatars")).msg).toMatch(/row-level security/);
  });
  it("nobody overwrites a picture: there is no update", async () => {
    expect((await as(ADM, `with x as (update storage.objects set name = '${n("renamed.png")}' where bucket_id = 'site-media' and name = '${n("ok.png")}' returning 1) select count(*)::int r from x`)).r).toBe(0);
  });
  it("an administrator can list and remove pictures; others see and remove none", async () => {
    expect((await as(ADM, `select count(*)::int r from storage.objects where bucket_id = 'site-media' and name like '${RUN}-%'`)).r).toBeGreaterThan(0);
    expect((await as(CAND, `select count(*)::int r from storage.objects where bucket_id = 'site-media' and name like '${RUN}-%'`)).r).toBe(0);
    expect((await as(CAND, `with x as (delete from storage.objects where bucket_id = 'site-media' and name like '${RUN}-%' returning 1) select count(*)::int r from x`)).r).toBe(0);
    expect((await as(ADM, `with x as (delete from storage.objects where bucket_id = 'site-media' and name = '${n("ok.gif")}' returning 1) select count(*)::int r from x`)).r).toBe(1);
  });
});
