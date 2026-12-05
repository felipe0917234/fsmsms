'use strict';
// O mundo de mentira dos testes termina em 06/10/2026. Para o resultado não depender do dia em que o teste roda,
// desloca o relógio do processo para um "agora" fixo (o tempo continua andando a partir dele).
const RealDate = Date;
function shiftTo(iso) {
  const offset = RealDate.parse(iso) - RealDate.now();
  class ShiftedDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(RealDate.now() + offset); else super(...args); }
    static now() { return RealDate.now() + offset; }
  }
  global.Date = ShiftedDate;
  return () => { global.Date = RealDate; };
}
module.exports = { shiftTo };
