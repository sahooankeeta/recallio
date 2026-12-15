-- Hand-written (the storage schema is not managed by Prisma, so this is not in schema.prisma).
-- The browser uploads PDFs straight to Supabase Storage (tus resumable uploads) with the
-- user's own Supabase JWT. This policy lets an authenticated user INSERT only into their own
-- folder of the private "recallio" bucket: recallio/<their uid>/... (the backend picks the
-- path ${userId}/${documentId}.pdf). No UPDATE/DELETE policy: deletes go through the
-- backend's secret key, and uploads never overwrite (no x-upsert).
create policy "recallio: users upload own pdfs" on storage.objects for insert to authenticated with check (bucket_id = 'recallio' and (storage.foldername(name))[1] = (select auth.uid())::text);
