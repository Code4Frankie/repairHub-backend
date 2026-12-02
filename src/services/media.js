// src/services/media.js
//
// Shared helpers for photos. Photos are uploaded first through POST /media (which gives back an id),
// then attached to a record by sending the ids with the action.
//
//   // inside your transaction, after creating the record:
//   await attachMedia(client, { mediaIds, userId: req.user.id, parent: 'request', parentId: request.id });
//   await attachMedia(client, { mediaIds, userId, parent: 'jobEvent', parentId: event.id, min: 1 });
//   await attachMedia(client, { mediaIds, userId, parent: 'claim', parentId: claim.id, min: 1 });
//
//   // when building a response:
//   const photos = await getPhotosFor(pool, 'jobEvent', [e1.id, e2.id]);   // Map: id -> [Photo]
//
// Validate mediaIds in your route with z.array(z.string().uuid()) before calling attachMedia.
//
// Owner: media (feature/media-and-verification). The upload endpoint and Cloudinary thumbnails are added
// there. The function names and arguments below must not change.
import { AppError } from '../utils/respond.js';

const MAX_PER_ACTION = 5;

// Fixed map. The column names are never taken from user input.
const PARENT_COLUMNS = { request: 'request_id', jobEvent: 'job_event_id', claim: 'claim_id' };

// Photo as the API returns it. thumbUrl is the full URL until the media owner adds a resized one.
const photoView = (row) => ({ id: row.id, url: row.url, thumbUrl: row.url });

// Attaches photos the caller already uploaded. Run it inside your transaction.
// Throws 422 EVIDENCE_REQUIRED, LIMIT_EXCEEDED or MEDIA_INVALID.
async function attachMedia(client, { mediaIds = [], userId, parent, parentId, min = 0, max = MAX_PER_ACTION }) {
  const column = PARENT_COLUMNS[parent];
  if (!column) throw new Error(`Unknown media parent: ${parent}`);

  const ids = [...new Set(mediaIds)];
  if (ids.length < min) {
    throw new AppError(422, 'EVIDENCE_REQUIRED', min === 1 ? 'Attach at least one photo' : `Attach at least ${min} photos`);
  }
  if (ids.length > max) throw new AppError(422, 'LIMIT_EXCEEDED', `You can attach at most ${max} photos`);
  if (ids.length === 0) return [];

  // Only photos the caller uploaded that are not already attached to anything
  const r = await client.query(
    `UPDATE media SET ${column} = $1
      WHERE id = ANY($2::uuid[]) AND uploaded_by = $3
        AND request_id IS NULL AND job_event_id IS NULL AND claim_id IS NULL
      RETURNING id`,
    [parentId, ids, userId]
  );
  if (r.rowCount !== ids.length) {
    throw new AppError(422, 'MEDIA_INVALID', 'One or more photos are not yours, do not exist, or are already used');
  }
  return r.rows.map((x) => x.id);
}

// Loads photos for one or many parents. Returns a Map of parentId -> [Photo] (empty list if none).
async function getPhotosFor(db, parent, parentIds) {
  const column = PARENT_COLUMNS[parent];
  if (!column) throw new Error(`Unknown media parent: ${parent}`);

  const map = new Map(parentIds.map((id) => [id, []]));
  if (parentIds.length === 0) return map;

  const r = await db.query(
    `SELECT id, url, ${column} AS parent_id FROM media
      WHERE ${column} = ANY($1::uuid[]) ORDER BY created_at`,
    [parentIds]
  );
  r.rows.forEach((row) => map.get(row.parent_id).push(photoView(row)));
  return map;
}

export { attachMedia, getPhotosFor, photoView, MAX_PER_ACTION };
