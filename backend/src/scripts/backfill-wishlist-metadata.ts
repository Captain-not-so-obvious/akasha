import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { fetchMediaDetails } from '../services/tmdb.service.js';

const BATCH_SIZE = 3;
const BATCH_PAUSE_MS = 150;

interface LegacyRow {
  id: number;
  tmdbId: number | null;
  mediaType: 'movie' | 'tv' | null;
  domain: string;
  extraMeta: Prisma.JsonValue | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mergeExtraMeta(
  existing: Prisma.JsonValue | null,
  details: { overview: string; backdropUrl: string | null; voteAverage: number | null }
): Prisma.InputJsonValue {
  const baseObj =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};

  return {
    ...baseObj,
    overview: details.overview,
    backdropUrl: details.backdropUrl,
    voteAverage: details.voteAverage,
  } as Prisma.InputJsonValue;
}

async function main(): Promise<void> {
  const legacyRows = (await prisma.wishlist.findMany({
    where: {
      domain: { in: ['movie', 'tv'] },
      tmdbId: { not: null },
      OR: [{ title: 'Sem título' }, { title: '' }],
    },
    select: {
      id: true,
      tmdbId: true,
      mediaType: true,
      domain: true,
      extraMeta: true,
    },
  })) as LegacyRow[];

  const grouped = new Map<string, { tmdbId: number; mediaType: 'movie' | 'tv'; rows: LegacyRow[] }>();

  for (const row of legacyRows) {
    if (!row.tmdbId) continue;
    const mediaType: 'movie' | 'tv' = row.mediaType ?? (row.domain === 'tv' ? 'tv' : 'movie');
    const key = `${mediaType}:${row.tmdbId}`;
    const existingGroup = grouped.get(key);
    if (existingGroup) {
      existingGroup.rows.push(row);
    } else {
      grouped.set(key, { tmdbId: row.tmdbId, mediaType, rows: [row] });
    }
  }

  const groups = Array.from(grouped.values());
  let updatedRows = 0;
  let skippedRows = 0;

  for (let i = 0; i < groups.length; i += BATCH_SIZE) {
    const batch = groups.slice(i, i + BATCH_SIZE);

    await Promise.all(
      batch.map(async (group) => {
        let details = await fetchMediaDetails(group.tmdbId, group.mediaType);
        if (!details) {
          const fallbackType: 'movie' | 'tv' = group.mediaType === 'movie' ? 'tv' : 'movie';
          details = await fetchMediaDetails(group.tmdbId, fallbackType);
        }

        if (!details) {
          skippedRows += group.rows.length;
          console.warn(
            `[Backfill] Sem dados no TMDB para ${group.mediaType}:${group.tmdbId} (${group.rows.length} registro(s)).`
          );
          return;
        }

        const releaseYear = details.releaseDate
          ? Number(details.releaseDate.slice(0, 4)) || null
          : null;

        for (const row of group.rows) {
          await prisma.wishlist.update({
            where: { id: row.id },
            data: {
              title: details.title,
              coverUrl: details.posterUrl,
              releaseYear,
              extraMeta: mergeExtraMeta(row.extraMeta, details),
            },
          });
          updatedRows++;
        }
      })
    );

    if (i + BATCH_SIZE < groups.length) {
      await sleep(BATCH_PAUSE_MS);
    }
  }

  const remainingSemTitulo = await prisma.wishlist.count({
    where: {
      domain: { in: ['movie', 'tv'] },
      OR: [{ title: 'Sem título' }, { title: '' }],
    },
  });

  console.log(
    JSON.stringify(
      {
        totalLegacyRows: legacyRows.length,
        uniqueTmdbKeys: groups.length,
        updatedRows,
        skippedRows,
        remainingSemTitulo,
      },
      null,
      2
    )
  );
}

main()
  .catch((err: unknown) => {
    console.error('[Backfill] Erro fatal:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
