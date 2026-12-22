export const MARKS_STYLE = `
[hidden]{display:none!important}
.mk-toggle{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;background:transparent;color:var(--dim);border:1px solid var(--line-solid);border-radius:3px;font:inherit;cursor:pointer;white-space:nowrap}
.mk-toggle[aria-pressed=true]{background:var(--hover);color:var(--fg)}
.mk-toggle .ct{font-family:'Geist Mono',ui-monospace,monospace;color:var(--dim)}
.mk-toggle:focus-visible,.btn:focus-visible,.s:focus-visible,.link:focus-visible,.pop textarea:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.ro.signed{color:var(--prose);white-space:normal;overflow-wrap:anywhere}
.ro.signed b{color:var(--fg);font-weight:500}
.ro.signed .lnk{min-height:24px}
.bar{position:relative}
.fld{display:grid;gap:5px;min-width:0}
.fld label,.pop .cl{font-size:12.5px;font-weight:500;color:var(--fg)}
.fld .in{height:32px;width:100%;max-width:240px;border:0;border-radius:3px;background:var(--rail);padding:0 10px;color:var(--fg);font:inherit;font-size:13px;box-shadow:inset 0 0 0 1px #6b7178;outline:0}
.fld .in:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.fld .in.bad{box-shadow:inset 0 0 0 1px #f2555a}
.fld .help{font-size:12px;color:var(--dim);line-height:1.45}
.fld .help b{color:var(--prose);font-weight:500}
.fld .err{display:flex;gap:6px;align-items:flex-start;font-size:12px;color:#f2555a;line-height:1.45}
.identity-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--dim)}
.identity-line b{color:var(--fg);font-weight:500}
.gtag{display:inline-flex;align-items:center;gap:4px;padding:0 5px;height:18px;border:1px dashed #6b7178;border-radius:2px;font-size:11px;color:var(--prose);white-space:nowrap}
.gtag .ico,.verified-mark .ico{width:12px;height:12px}
.verified-mark{display:inline-flex;color:var(--dim)}
.who-name{display:inline-flex;align-items:center;gap:4px}
.legend .verified-key{display:inline-flex;align-items:center;gap:6px}
.notice.info{background:var(--rail);box-shadow:inset 0 0 0 1px #2a3037}
.namepop{top:calc(100% + 6px);right:12px;width:300px}
.pop .who-slot:empty{display:none}
.tabs .t i{font-style:normal;margin-left:6px;padding:0 6px;background:#1d2126;color:var(--dim);border-radius:9px;font-size:11px;line-height:18px}
.tools{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;min-height:44px;padding:6px 12px;background:var(--region);border-bottom:1px solid var(--line-solid);flex:none}
.seg{display:inline-flex;border:1px solid var(--line-solid);border-radius:3px;overflow:hidden}
.seg .s{height:32px;padding:0 10px;display:inline-flex;align-items:center;gap:6px;background:transparent;color:var(--dim);border:0;border-right:1px solid var(--line-solid);font:inherit;cursor:pointer}
.seg .s:last-child{border-right:0}
.seg .s:hover{color:var(--fg)}
.seg .s.on{background:var(--hover);color:var(--fg);box-shadow:inset 0 -2px 0 var(--acc)}
.seg .s:disabled{opacity:.45;cursor:not-allowed}
.s kbd{font-family:'Geist Mono',ui-monospace,monospace;font-size:11px;color:var(--dim)}
.say{color:var(--prose);font-size:12.5px}
.view{flex:1;min-height:0;display:flex}
.stage{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden;background:var(--bg)}
.stage .frames{position:absolute;inset:0}
.pct{position:absolute;top:8px;right:8px;z-index:2;padding:3px 7px;border-radius:3px;background:#171a1e;color:#e6e8ea;font:600 11px 'Geist Mono',ui-monospace,monospace;pointer-events:none}
.pct[hidden]{display:none}
.ink{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1}
.ink.pen{pointer-events:auto;cursor:crosshair;touch-action:none}
.ink .badge{pointer-events:auto;cursor:pointer}
.panel{flex:none;width:clamp(320px,24vw,440px);overflow-y:auto;background:var(--rail);border-left:1px solid var(--line-solid)}
.mb{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:21px;height:21px;padding:0 4px;border-radius:50%;background:#ff5cc8;color:#1a0614;font:700 11px 'Geist Mono',ui-monospace,monospace}
.mb.x{background:#c6ef3e;color:#161c02;border-radius:3px}
.ph{padding:12px 14px;border-bottom:1px solid var(--line-solid)}
.ph .h{display:flex;gap:6px;font-weight:600;font-size:13px}
.ph em{font-style:normal;color:var(--dim)}
.legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:6px;color:var(--dim);font-size:12px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.legend .mb{height:14px;min-width:14px;padding:0}
.row{display:grid;grid-template-columns:24px minmax(0,1fr);gap:4px 10px;padding:10px 14px;border-bottom:1px solid var(--line);color:var(--fg);position:relative}
.row:hover{background:#171a1e}
.row.sel{background:var(--hover);box-shadow:inset 2px 0 0 var(--acc)}
.row.sel.x{box-shadow:inset 2px 0 0 #c6ef3e}
.row .c{overflow-wrap:anywhere;white-space:pre-wrap;font-size:13px;line-height:1.45;text-align:left}
.row .pick{background:transparent;border:0;padding:0;color:inherit;font:inherit;cursor:pointer;min-width:0}
.row .lbl{color:var(--dim);align-self:center}
.row .m{grid-column:2;display:flex;flex-wrap:wrap;gap:4px 10px;color:var(--dim);font-size:12px;align-items:center;min-width:0}
.row .m .em{overflow-wrap:anywhere;color:var(--prose)}
.row .saved{color:#5fd38a;display:inline-flex;gap:4px;align-items:center}
.row .edited{font-style:italic}
.row .acts{grid-column:2;display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.row .wide{grid-column:2}
.row.editing{background:var(--hover)}
.ico{width:14px;height:14px;flex:none;display:inline-block;vertical-align:-2px}
.edit{grid-column:1/-1;display:grid;gap:8px;margin-top:2px;min-width:0}
.edit textarea{min-height:72px;width:100%;resize:vertical;border:0;border-radius:3px;background:var(--rail);padding:10px;color:var(--fg);font:inherit;line-height:1.45;box-shadow:inset 0 0 0 1px var(--acc);outline:0}
.edit textarea:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.edit .shape{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dim)}
.edit .ft{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.edit .ft .k{margin-right:auto;font-size:12px;color:var(--dim)}
.slot:empty{display:none}
.lnk{background:none;border:0;padding:0;min-height:24px;color:var(--acc);font:inherit;font-size:12px;text-decoration:underline;text-decoration-color:rgba(79,209,255,.4);text-underline-offset:3px;cursor:pointer}
.lnk:focus-visible,.row .pick:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.undo{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--line);font-size:12.5px;color:var(--prose);background:var(--rail)}
.undo .ico{color:var(--dim)}
.undo .t{margin-left:auto;color:var(--dim);font-family:'Geist Mono',ui-monospace,monospace;font-variant-numeric:tabular-nums}
.notice{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:3px;font-size:12.5px;line-height:1.45;color:var(--prose);flex-wrap:wrap}
.notice>span{flex:1 1 180px;min-width:0;overflow-wrap:anywhere}
.notice.crit{background:rgba(242,85,90,.07);box-shadow:inset 0 0 0 1px rgba(242,85,90,.35)}
.notice.warn{background:rgba(245,165,36,.08);box-shadow:inset 0 0 0 1px rgba(245,165,36,.3)}
.notice .lead{font-weight:600}
.notice.crit .lead,.notice.crit>.ico{color:#f2555a}
.notice.warn .lead,.notice.warn>.ico{color:#f5a524}
.btn.sm{height:28px;padding:0 10px}
a.btn{display:inline-flex;align-items:center;text-decoration:none}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px}
.btn.del{background:transparent;color:#f2555a}
.btn.del:hover{background:rgba(242,85,90,.07)}
.spin{width:12px;height:12px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;display:inline-block;animation:sp .8s linear infinite}
@keyframes sp{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation:none}}
.status:empty{display:none}
.status,.note{padding:12px 14px;color:var(--prose);font-size:12.5px;margin:0}
.problem{display:grid;gap:8px;justify-items:start;padding:12px 14px;color:#ff8a80}
.problem p{margin:0}
.panel-foot{display:grid;gap:4px;padding:12px 14px;color:var(--dim);font-size:12px}
.link{background:none;border:0;padding:0;color:var(--acc);font:inherit;cursor:pointer;text-decoration:underline}
.btn{height:30px;padding:0 12px;border-radius:3px;border:1px solid var(--line-solid);background:var(--hover);color:var(--fg);font:inherit;cursor:pointer}
.btn.primary{background:var(--acc);border-color:var(--acc);color:#04131a;font-weight:600}
.btn.ghost{background:transparent}
.btn[aria-disabled=true]{opacity:.7;cursor:progress}
.pop{position:absolute;z-index:5;display:grid;gap:10px;width:320px;max-width:calc(100% - 16px);padding:12px;background:#171a1e;border-radius:3px;box-shadow:0 8px 24px rgba(0,0,0,.5),0 0 0 1px #2a3037}
.pop .hd{display:flex;align-items:center;gap:8px;font-weight:500}
.pop .ver{margin-left:auto;color:var(--dim);font-weight:400;font-size:12px}
.pop textarea{width:100%;min-height:72px;resize:none;padding:10px;border:0;border-radius:3px;background:var(--rail);color:var(--fg);font:inherit;line-height:1.45;outline:1px solid var(--acc)}
.pop .problem{padding:0;color:#ff8a80;font-size:12px;margin:0;display:block}
.pop .ft{display:flex;align-items:center;gap:8px}
.namepop .ft{justify-content:flex-end}
.pop .k{margin-right:auto;color:var(--dim);font-size:12px}
@media (max-width:1023px){
body.marks-on .view{flex-direction:column;overflow-y:auto}
body.marks-on .stage{flex:none;position:sticky;top:0;z-index:2}
body.marks-on .panel{width:auto;flex:none;border-left:0;border-top:1px solid var(--line-solid);overflow-y:visible}
}
@media (max-width:700px){
.mk-toggle,.btn,.btn.sm{height:44px}
.fld .in{height:44px;max-width:none}
.ro.signed .lnk{min-height:44px;display:inline-flex;align-items:center}
.namepop{position:static;width:auto;margin:8px 12px;flex-basis:100%}
.pop .ft .btn{flex:1}
.row .acts .btn,.edit .ft .btn{flex:1;white-space:nowrap}
.edit .ft .k{display:none}
.row{padding:12px}
.seg .s{min-width:44px;height:44px;justify-content:center}
.seg .s .lbl,.seg .s kbd{display:none}
.pop{position:fixed;left:0!important;right:0;bottom:0;top:auto!important;width:auto;max-width:none;border-radius:12px 12px 0 0}
}
`;
