(() => {
  'use strict';

  function seatKey(value) {
    return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase() : '';
  }

  const code = /^(\d{1,5})(-[a-z0-9]{1,8}-a09)$/i;
  const range = /^(\d{1,5}-[a-z0-9]{1,8}-a09)\s*(?:to|à|–|—|\.\.|-)\s*(\d{1,5}-[a-z0-9]{1,8}-a09)$/iu;

  function seatRange(value) {
    const match = range.exec(seatKey(value));
    if (!match) return null;
    const [, first, section] = code.exec(match[1]);
    const [, last, endSection] = code.exec(match[2]);
    if (section !== endSection || Number(first) > Number(last)) return null;
    return { section, first: Number(first), last: Number(last) };
  }

  function seatRank(preferences, seat, type) {
    const key = seatKey(seat);
    const furniture = seatKey(type);
    const [, number, section] = code.exec(key) ?? [];
    return preferences.findIndex(preference => {
      const exact = seatKey(preference);
      if (!exact) return false;
      if (exact === key || exact === furniture) return true;
      const bounds = seatRange(exact);
      return bounds && bounds.section === section && Number(number) >= bounds.first && Number(number) <= bounds.last;
    });
  }

  function seatTypeAllowed(excludedTypes, seatType) {
    if (!excludedTypes.length) return true;
    const furniture = seatKey(seatType);
    return Boolean(furniture) && !excludedTypes.some(type => seatKey(type) === furniture);
  }

  const preferences = { seatKey, seatRank, seatTypeAllowed };
  if (typeof module !== 'undefined' && module.exports) module.exports = preferences;
  else globalThis.HsgSeatPreferences = preferences;
})();
