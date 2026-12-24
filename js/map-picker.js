// =============================================================================
// js/map-picker.js — Selector de Ubicación Gratuito (Leaflet + OSM + Nominatim)
// Cero API keys, cero íconos PNG rotos en producción (pin L.divIcon MICCI)
// y degradación resiliente si Nominatim o la red no responden.
// =============================================================================

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export const SANTO_DOMINGO_CENTER = Object.freeze({
  lat: 18.4861,
  lng: -69.9312,
  zoom: 13,
});

const OSM_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';

function roundCoord(value) {
  return Number(Number(value).toFixed(6));
}

function createMicciPinIcon() {
  return L.divIcon({
    className: 'micci-map-pin-wrap',
    html: '<div class="micci-map-pin" aria-hidden="true"><span class="micci-map-pin-dot"></span></div>',
    iconSize: [28, 36],
    iconAnchor: [14, 36],
  });
}

function formatNominatimAddress(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const addr = payload.address && typeof payload.address === 'object' ? payload.address : null;
  if (addr) {
    const road = [addr.road || addr.pedestrian || addr.residential, addr.house_number]
      .filter(Boolean)
      .join(' ');
    const area =
      addr.neighbourhood ||
      addr.suburb ||
      addr.quarter ||
      addr.city_district ||
      addr.town ||
      addr.village;
    const city = addr.city || addr.municipality || addr.state_district || addr.state;
    const parts = [road, area, city].filter((p, idx, arr) => p && arr.indexOf(p) === idx);
    if (parts.length >= 2) {
      return parts.join(', ');
    }
  }
  const display = typeof payload.display_name === 'string' ? payload.display_name.trim() : '';
  if (!display) return '';
  return display.split(',').slice(0, 4).map((s) => s.trim()).filter(Boolean).join(', ');
}

export async function searchNominatimDR(query, externalSignal) {
  const cleanQuery = String(query || '').trim();
  if (cleanQuery.length < 3) {
    return { results: [], error: '' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return { results: [], error: '', aborted: true };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const params = new URLSearchParams({
      format: 'json',
      countrycodes: 'do',
      limit: '5',
      addressdetails: '1',
      q: cleanQuery,
    });
    const res = await fetch(`${NOMINATIM_BASE}/search?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        results: [],
        error: 'El buscador de direcciones no respondió. Puedes mover el mapa o escribir la dirección manualmente.',
      };
    }
    const data = await res.json();
    if (!Array.isArray(data)) {
      return { results: [], error: '' };
    }
    const results = data
      .map((item) => {
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        const formatted = formatNominatimAddress(item) || String(item.display_name || '').trim();
        return {
          lat: roundCoord(lat),
          lng: roundCoord(lng),
          label: formatted || `${roundCoord(lat)}, ${roundCoord(lng)}`,
        };
      })
      .filter(Boolean);
    return { results, error: '' };
  } catch (err) {
    if (err && err.name === 'AbortError' && externalSignal?.aborted) {
      return { results: [], error: '', aborted: true };
    }
    return {
      results: [],
      error: 'No se pudo consultar el buscador en este momento. Puedes marcar el mapa o escribir tu dirección.',
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function reverseGeocodeLocation(lat, lng, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return { address: '', aborted: true };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const params = new URLSearchParams({
      format: 'json',
      lat: String(roundCoord(lat)),
      lon: String(roundCoord(lng)),
      addressdetails: '1',
    });
    const res = await fetch(`${NOMINATIM_BASE}/reverse?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return { address: '', failed: true };
    const data = await res.json();
    const formatted = formatNominatimAddress(data);
    return { address: formatted, failed: !formatted };
  } catch (err) {
    if (err && err.name === 'AbortError' && externalSignal?.aborted) {
      return { address: '', aborted: true };
    }
    return { address: '', failed: true };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function requestBrowserLocation() {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({
        ok: false,
        error: 'Tu navegador no soporta geolocalización. Puedes buscar o tocar un punto en el mapa.',
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = roundCoord(pos.coords.latitude);
        const lng = roundCoord(pos.coords.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          resolve({
            ok: false,
            error: 'No se pudo leer tu ubicación exacta. Marca el punto manualmente en el mapa.',
          });
          return;
        }
        resolve({ ok: true, lat, lng });
      },
      (err) => {
        if (err && err.code === 1) {
          resolve({
            ok: false,
            error: 'Permiso de ubicación denegado. Puedes buscar tu sector o tocar el mapa para marcar el punto.',
          });
          return;
        }
        if (err && err.code === 3) {
          resolve({
            ok: false,
            error: 'Se agotó el tiempo al obtener tu ubicación. Toca el mapa o escribe tu dirección.',
          });
          return;
        }
        resolve({
          ok: false,
          error: 'No pudimos detectar tu ubicación actual. Toca el mapa o busca tu dirección arriba.',
        });
      },
      {
        enableHighAccuracy: true,
        timeout: 9000,
        maximumAge: 30000,
      },
    );
  });
}

export function createCheckoutMapPicker(callbacks = {}) {
  const { onLocationChange, onAddressResolved, onStatusChange } = callbacks;

  let map = null;
  let marker = null;
  let currentLocation = null;
  let reverseAbort = null;
  let invalidateTimers = [];

  function clearTimers() {
    for (const id of invalidateTimers) {
      clearTimeout(id);
    }
    invalidateTimers = [];
  }

  function invalidate() {
    if (!map) return;
    try {
      map.invalidateSize({ animate: false });
    } catch {
      // Ignorar si el contenedor ya fue removido
    }
  }

  function scheduleInvalidate() {
    clearTimers();
    invalidateTimers.push(
      setTimeout(() => invalidate(), 60),
      setTimeout(() => invalidate(), 260),
      setTimeout(() => invalidate(), 480),
    );
  }

  async function runReverseGeocode(lat, lng) {
    if (reverseAbort) {
      reverseAbort.abort();
    }
    reverseAbort = new AbortController();
    onStatusChange?.('Buscando dirección del punto seleccionado...');
    const res = await reverseGeocodeLocation(lat, lng, reverseAbort.signal);
    if (res.aborted) return;
    if (res.address) {
      onAddressResolved?.(res.address);
      onStatusChange?.('');
    } else {
      onStatusChange?.(
        'Pin guardado en el mapa. Si lo necesitas, completa o ajusta tu dirección escrita abajo.',
      );
    }
  }

  function placeMarker(lat, lng, options = {}) {
    const {
      pan = true,
      zoom = null,
      reverse = true,
      resolvedAddress = '',
    } = options;
    const nextLat = roundCoord(lat);
    const nextLng = roundCoord(lng);
    currentLocation = { lat: nextLat, lng: nextLng };

    if (map) {
      if (!marker) {
        marker = L.marker([nextLat, nextLng], {
          draggable: true,
          icon: createMicciPinIcon(),
          keyboard: true,
          title: 'Ubicación de entrega seleccionada',
        }).addTo(map);
        marker.on('dragend', () => {
          const pos = marker.getLatLng();
          const dragged = { lat: roundCoord(pos.lat), lng: roundCoord(pos.lng) };
          currentLocation = dragged;
          onLocationChange?.(dragged);
          runReverseGeocode(dragged.lat, dragged.lng);
        });
      } else {
        marker.setLatLng([nextLat, nextLng]);
      }

      if (pan) {
        const targetZoom = zoom ?? Math.max(map.getZoom(), 16);
        map.setView([nextLat, nextLng], targetZoom, { animate: true });
      }
    }

    onLocationChange?.(currentLocation);

    if (resolvedAddress) {
      onAddressResolved?.(resolvedAddress);
      onStatusChange?.('');
    } else if (reverse) {
      runReverseGeocode(nextLat, nextLng);
    }
  }

  function clearPin() {
    if (reverseAbort) {
      reverseAbort.abort();
      reverseAbort = null;
    }
    if (marker && map) {
      map.removeLayer(marker);
    }
    marker = null;
    currentLocation = null;
    onLocationChange?.(null);
    onStatusChange?.('');
  }

  function mount(containerEl, initialLocation = null) {
    destroy();
    if (!containerEl) return;

    const startLat = initialLocation?.lat ?? SANTO_DOMINGO_CENTER.lat;
    const startLng = initialLocation?.lng ?? SANTO_DOMINGO_CENTER.lng;
    const startZoom = initialLocation ? 16 : SANTO_DOMINGO_CENTER.zoom;

    map = L.map(containerEl, {
      center: [startLat, startLng],
      zoom: startZoom,
      zoomControl: true,
      scrollWheelZoom: false,
      attributionControl: true,
    });

    L.tileLayer(OSM_TILE_URL, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(map);

    map.on('click', (ev) => {
      if (!ev || !ev.latlng) return;
      placeMarker(ev.latlng.lat, ev.latlng.lng, { pan: true, reverse: true });
    });

    if (initialLocation && Number.isFinite(initialLocation.lat) && Number.isFinite(initialLocation.lng)) {
      placeMarker(initialLocation.lat, initialLocation.lng, { pan: false, reverse: false });
    }

    scheduleInvalidate();
  }

  function destroy() {
    clearTimers();
    if (reverseAbort) {
      reverseAbort.abort();
      reverseAbort = null;
    }
    if (map) {
      try {
        map.remove();
      } catch {
        // Ignorar errores al desmontar
      }
    }
    map = null;
    marker = null;
  }

  return {
    mount,
    invalidate,
    scheduleInvalidate,
    placeMarker,
    clearPin,
    getLocation: () => (currentLocation ? { ...currentLocation } : null),
    destroy,
  };
}
