// Copied from Dirigente Movimento (https://github.com/sirmmo/dirigente-movimento, js/daylight.js, GPL-3.0-or-later, same author), unchanged but for this line.
// Day and night at a station from the shift's clock: the sun's height there on the day, as a
// light level for the station view (0 at night, 1 by day; the lamps come on at dusk). A small
// solar model (declination, the equation of time, the local time zone with summer time), good to
// a few minutes, which is all a station's lights need.
/** lat, lon of the station; date "YYYYMMDD"; secs after local midnight. Light is 0 below -6 degrees, 1 above +6. */
export function sunLight(lat, lon, date, secs) {
  const [y, m, d] = [Number(date.slice(0, 4)), Number(date.slice(4, 6)), Number(date.slice(6, 8))];
  const N = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 864e5);
  const summer = m > 3 && m < 11;     // summer time, near enough (April to October)
  const tz = lon < -30 ? (summer ? -4 : -5) : (summer ? 2 : 1);
  const B = 2 * Math.PI * (N - 81) / 364;
  const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);
  const solar = secs / 60 - tz * 60 + lon * 4 + eot;
  const H = (solar / 4 - 180) * Math.PI / 180;
  const dec = -23.44 * Math.PI / 180 * Math.cos(2 * Math.PI / 365 * (N + 10));
  const phi = lat * Math.PI / 180;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)) * 180 / Math.PI;
  return Math.max(0, Math.min(1, (alt + 6) / 12));
}
