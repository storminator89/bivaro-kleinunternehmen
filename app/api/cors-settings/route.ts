import { protectMutation, MAX_API_JSON_BODY_BYTES } from '@/lib/request-security';
/**
 * CORS Settings API
 * 
 * Ermöglicht Benutzern, ihre erlaubten Origins für API-Aufrufe zu verwalten.
 * Diese Origins werden bei API-Anfragen mit dem API-Key des Benutzers geprüft.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { inTransaction } from '@/lib/db-transaction';
import type { Prisma } from '@prisma/client';

async function loadOrigins(db: Pick<Prisma.TransactionClient, 'settings'>, userId: string): Promise<string[]> {
  const settings = await db.settings.findUnique({ where: { userId }, select: { allowedOrigins: true } });
  try {
    const origins: unknown = settings?.allowedOrigins ? JSON.parse(settings.allowedOrigins) : [];
    return Array.isArray(origins) ? origins.filter((origin): origin is string => typeof origin === 'string') : [];
  } catch {
    return [];
  }
}

// URL-Validierung
function isValidOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    // Nur HTTP/HTTPS erlauben
    if (!['http:', 'https:'].includes(url.protocol)) {
      return false;
    }
    // Kein Pfad erlaubt (nur Origin)
    if (url.pathname !== '/' && url.pathname !== '') {
      return false;
    }
    // Keine Query-Parameter oder Hash
    if (url.search || url.hash) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Origin normalisieren (trailing slash entfernen)
function normalizeOrigin(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.host}`;
}

// GET - Erlaubte Origins abrufen
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
    }

    return NextResponse.json({
      origins: await loadOrigins(prisma, session.user.id),
      defaultOrigins: ['http://localhost:3000', 'https://localhost:3000'],
      maxOrigins: 20,
    });
  } catch (error) {
    console.error('Error fetching CORS settings:', error);
    return NextResponse.json(
      { error: 'Fehler beim Abrufen der CORS-Einstellungen' },
      { status: 500 }
    );
  }
}

// PUT - Erlaubte Origins aktualisieren
async function putHandler(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
    }

    const body = await request.json();
    const { origins } = body;

    // Validierung
    if (!Array.isArray(origins)) {
      return NextResponse.json(
        { error: 'origins muss ein Array sein' },
        { status: 400 }
      );
    }

    // Maximal 20 Origins erlaubt
    if (origins.length > 20) {
      return NextResponse.json(
        { error: 'Maximal 20 Origins erlaubt' },
        { status: 400 }
      );
    }

    // Validiere und normalisiere alle Origins
    const validatedOrigins: string[] = [];
    const invalidOrigins: string[] = [];

    for (const origin of origins) {
      if (typeof origin !== 'string' || !origin.trim()) {
        continue;
      }

      const trimmedOrigin = origin.trim();
      if (isValidOrigin(trimmedOrigin)) {
        const normalized = normalizeOrigin(trimmedOrigin);
        if (!validatedOrigins.includes(normalized)) {
          validatedOrigins.push(normalized);
        }
      } else {
        invalidOrigins.push(trimmedOrigin);
      }
    }

    if (invalidOrigins.length > 0) {
      return NextResponse.json(
        {
          error: 'Ungültige Origins gefunden',
          invalidOrigins,
          hint: 'Origins müssen vollständige URLs sein (z.B. https://example.com) ohne Pfad',
        },
        { status: 400 }
      );
    }

    // Settings erstellen oder aktualisieren
    await prisma.settings.upsert({
      where: { userId: session.user.id },
      update: { allowedOrigins: JSON.stringify(validatedOrigins) },
      create: {
        userId: session.user.id,
        allowedOrigins: JSON.stringify(validatedOrigins),
      },
    });

    return NextResponse.json({
      success: true,
      origins: validatedOrigins,
      message: `${validatedOrigins.length} Origin(s) gespeichert`,
    });
  } catch (error) {
    console.error('Error updating CORS settings:', error);
    return NextResponse.json(
      { error: 'Fehler beim Speichern der CORS-Einstellungen' },
      { status: 500 }
    );
  }
}

// POST - Einzelne Origin hinzufügen
async function postHandler(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
    }

    const body = await request.json();
    const { origin } = body;

    if (!origin || typeof origin !== 'string') {
      return NextResponse.json(
        { error: 'origin ist erforderlich' },
        { status: 400 }
      );
    }

    const trimmedOrigin = origin.trim();
    if (!isValidOrigin(trimmedOrigin)) {
      return NextResponse.json(
        {
          error: 'Ungültige Origin',
          hint: 'Origin muss eine vollständige URL sein (z.B. https://example.com) ohne Pfad',
        },
        { status: 400 }
      );
    }

    const normalizedOrigin = normalizeOrigin(trimmedOrigin);

    const userId = session.user.id;
    return await inTransaction(async (tx) => {
      const currentOrigins = await loadOrigins(tx, userId);
      if (currentOrigins.includes(normalizedOrigin)) {
        return NextResponse.json({ error: 'Diese Origin ist bereits hinzugefügt' }, { status: 409 });
      }
      if (currentOrigins.length >= 20) {
        return NextResponse.json(
          { error: 'Maximal 20 Origins erlaubt. Bitte entfernen Sie zuerst eine bestehende Origin.' },
          { status: 400 },
        );
      }
      const origins = [...currentOrigins, normalizedOrigin];
      const allowedOrigins = JSON.stringify(origins);
      await tx.settings.upsert({
        where: { userId },
        update: { allowedOrigins },
        create: { userId, allowedOrigins },
      });

      return NextResponse.json({
        success: true,
        origin: normalizedOrigin,
        origins,
        message: 'Origin erfolgreich hinzugefügt',
      });
    });
  } catch (error) {
    console.error('Error adding CORS origin:', error);
    return NextResponse.json(
      { error: 'Fehler beim Hinzufügen der Origin' },
      { status: 500 }
    );
  }
}

// DELETE - Einzelne Origin entfernen
async function deleteHandler(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const origin = searchParams.get('origin');

    if (!origin) {
      return NextResponse.json(
        { error: 'origin Parameter ist erforderlich' },
        { status: 400 }
      );
    }

    const userId = session.user.id;
    return await inTransaction(async (tx) => {
      const currentOrigins = await loadOrigins(tx, userId);
      const origins = currentOrigins.filter((value) => value !== origin);
      if (origins.length === currentOrigins.length) {
        return NextResponse.json({ error: 'Origin nicht gefunden' }, { status: 404 });
      }
      await tx.settings.update({
        where: { userId },
        data: { allowedOrigins: JSON.stringify(origins) },
      });

      return NextResponse.json({
        success: true,
        origins,
        message: 'Origin erfolgreich entfernt',
      });
    });
  } catch (error) {
    console.error('Error removing CORS origin:', error);
    return NextResponse.json(
      { error: 'Fehler beim Entfernen der Origin' },
      { status: 500 }
    );
  }
}

export const PUT = protectMutation(putHandler, { maxBodyBytes: MAX_API_JSON_BODY_BYTES });
export const POST = protectMutation(postHandler, { maxBodyBytes: MAX_API_JSON_BODY_BYTES });
export const DELETE = protectMutation(deleteHandler);
