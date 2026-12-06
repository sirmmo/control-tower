// The terminal's announcer: what it says, and when. Boarding, the final call, a delay, an arrival
// landed, in the airport's own language (and English after it), with the fictional airlines and
// the real places' names in each language (game/places.toml). It decides the announcements from
// the shift's state, once each, and never changes the state. The voice and the chime are in
// js/sound.js; the words in game/i18n/<lang>.toml (announce.*).
//
//   const a = createAnnouncer({ G })
//   a.check(st) -> [{ id, key, args(lang) }]   the new announcements, oldest first

const hhmm = (s) => `${String(Math.floor(s / 3600) % 24).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;

export function createAnnouncer({ G }) {
  const said = new Set();
  const args = (f, extra = {}) => (lang) => {
    const al = G.airlines[f.airline] || {};
    const pl = G.places[f.place] || {};
    return { airline: al.name || f.airline, number: f.num, place: pl.names?.[lang] || pl.names?.en || f.place, time: hhmm(f.kind === 'dep' ? f.std : f.sta), gate: f.gate || f.stand || '', ...extra };
  };
  function check(st) {
    const out = [];
    const once = (id, key, a) => { if (said.has(id)) return; said.add(id); out.push({ id, key, args: a }); };
    for (const f of st.fl) {
      if (f.state === 'cancelled' || !f.airline) continue;
      const cargo = (G.airlines[f.airline]?.name || '').includes('Cargo');
      if (cargo) continue;
      if (f.kind === 'dep' && f.ac) {
        const a = st.ac.find((x) => x.id === f.ac);
        if (!a) continue;
        // Delayed: ready well after its time (a late inbound, a long turnaround).
        if (a.readyT && a.readyT > f.std + 10 * 60 && f.std - st.t < 30 * 60 && f.std > st.t - 300) once(`${f.id}|delay`, 'delay', args(f, { minutes: Math.round((a.readyT - f.std) / 60 / 5) * 5 }));
        if (['parked', 'ready'].includes(a.state)) {
          if (f.std - st.t < 30 * 60 && f.std - st.t > 12 * 60) once(`${f.id}|boarding`, f.gate ? 'boarding' : 'boarding_bus', args(f));
          else if (f.std - st.t <= 12 * 60 && st.t < f.std + 15 * 60) once(`${f.id}|final`, 'final_call', args(f));
        }
      }
      if (f.kind === 'arr' && f.landed !== undefined && st.t - f.landed < 120) once(`${f.id}|landed`, 'landed', args(f));
    }
    return out;
  }
  // Nothing about what happened before the player sat down.
  return { check, said, prime: (st) => { check(st); } };
}

/**
 * The radio, as the controller and the pilots would say it (in English, as in real air traffic
 * control, simplified): a line for a logged event, or null.
 */
export function radioLine(G, net, st, m) {
  const a = m.a || {};
  const ac = a.cs ? st.ac.find((x) => x.cs === a.cs) : null;
  const call = (cs) => { if (!cs) return ''; const code = cs.slice(0, 3); const al = G.airlines?.[code]; return al ? `${al.telephony} ${cs.slice(3)}` : cs; };
  const wind = () => `wind ${String(Math.round(st.wind.dir / 10) * 10 || 360).padStart(3, '0')} degrees ${Math.round(st.wind.kt)} knots`;
  const c = call(a.cs);
  switch (m.k) {
    case 'push': return `${c}, push and start approved.`;
    case 'taxi': return `${c}, taxi to ${/^\D*\d/.test(a.to) && !/ /.test(a.to) ? `stand ${a.to}` : `holding point ${a.to}`}.`;
    case 'holding': return `${c}: holding point ${a.at ? `${a.at}, ` : ''}runway ${desOf(net, st, a.rwy)}, ready for departure.`;
    case 'lineup': return `${c}, runway ${a.rwy}, line up and wait.`;
    case 'cleared-takeoff': return `${c}, ${wind()}, runway ${a.rwy}, cleared for take-off.`;
    case 'takeoff': return null;
    case 'released': return `${c}, cleared ILS approach runway ${a.rwy}.`;
    case 'cleared-land': return `${c}, runway ${a.rwy}, ${wind()}, cleared to land.`;
    case 'go-around': return a.why === 'atc' ? `${c}, go around, I say again, go around.` : `${c}: going around.`;
    case 'cross': return `${c}, cross runway ${desOf(net, st, a.rwy)}.`;
    case 'vacated': return `${c}: runway vacated.`;
    case 'emergency': return `MAYDAY MAYDAY MAYDAY, ${c}, request priority landing.`;
    case 'runway-direction': return `All stations, runway in use ${a.des}.`;
    case 'on-block': return null;
    default: return ac ? null : null;
  }
}
const desOf = (net, st, id) => { const R = net.rwyById.get(id); return R ? R.dirs[st.rw[id].dir].des : id; };
