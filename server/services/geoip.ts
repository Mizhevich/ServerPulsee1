import net from 'net';
import type { ApiSourceDiagnostic, ServerGeoInfo } from '../../src/types/tracker.ts';

const GEO_TIMEOUT_MS = 4500;

export async function lookupServerGeoIp(ip: string): Promise<{
  geo: ServerGeoInfo | null;
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const cleanIp = ip.trim();
  if (!net.isIPv4(cleanIp)) {
    return {
      geo: null,
      diagnostic: {
        id: 'geoip',
        name: 'GeoIP ipwho.is (Бесплатно)',
        status: 'not_found',
        configured: true,
        latencyMs: 0,
        summary: 'Нет IPv4-адреса сервера для геолокации',
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEO_TIMEOUT_MS);
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(cleanIp)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return {
        geo: null,
        diagnostic: {
          id: 'geoip',
          name: 'GeoIP ipwho.is (Бесплатно)',
          status: 'error',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: `HTTP ${res.status}`,
        },
      };
    }

    const json = (await res.json()) as {
      success?: boolean;
      country?: string;
      country_code?: string;
      city?: string;
      connection?: { isp?: string; org?: string };
    };

    if (!json.success) {
      return {
        geo: null,
        diagnostic: {
          id: 'geoip',
          name: 'GeoIP ipwho.is (Бесплатно)',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Геоданные не найдены',
        },
      };
    }

    const isp = json.connection?.isp ?? json.connection?.org ?? null;
    const geo: ServerGeoInfo = {
      ip: cleanIp,
      country: json.country ?? null,
      countryCode: json.country_code ?? null,
      city: json.city ?? null,
      isp,
    };

    return {
      geo,
      diagnostic: {
        id: 'geoip',
        name: 'GeoIP ipwho.is (Бесплатно)',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: `${geo.country ?? '—'}${geo.city ? `, ${geo.city}` : ''}${isp ? ` (${isp})` : ''}`,
      },
    };
  } catch (err) {
    return {
      geo: null,
      diagnostic: {
        id: 'geoip',
        name: 'GeoIP ipwho.is (Бесплатно)',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка GeoIP',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
