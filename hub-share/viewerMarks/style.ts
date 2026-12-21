export const MARKS_STYLE = `
[hidden]{display:none!important}
.mk-toggle{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;background:transparent;color:var(--dim);border:1px solid var(--line-solid);border-radius:3px;font:inherit;cursor:pointer;white-space:nowrap}
.mk-toggle[aria-pressed=true]{background:var(--hover);color:var(--fg)}
.mk-toggle .ct{font-family:'Geist Mono',ui-monospace,monospace;color:var(--dim)}
.mk-toggle:focus-visible,.btn:focus-visible,.row:focus-visible,.s:focus-visible,.link:focus-visible,.pop textarea:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.ro.signed{color:var(--prose);white-space:normal;overflow-wrap:anywhere}
.ro.signed b{color:var(--fg);font-weight:500}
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
.row{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;width:100%;min-height:64px;text-align:left;padding:10px 14px;background:transparent;border:0;border-bottom:1px solid var(--line-solid);color:var(--fg);font:inherit;cursor:pointer}
.row:hover{background:#171a1e}
.row.sel{background:var(--hover);box-shadow:inset 2px 0 0 var(--acc)}
.row .c{overflow-wrap:anywhere;white-space:pre-wrap}
.row .m{grid-column:2;display:flex;flex-wrap:wrap;gap:2px 10px;color:var(--dim);font-size:12px}
.row .m .em{overflow-wrap:anywhere}
.row .saved{color:#5fd38a}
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
.pop .k{margin-right:auto;color:var(--dim);font-size:12px}
@media (max-width:1023px){
body.marks-on .view{flex-direction:column;overflow-y:auto}
body.marks-on .stage{flex:none;position:sticky;top:0;z-index:2}
body.marks-on .panel{width:auto;flex:none;border-left:0;border-top:1px solid var(--line-solid);overflow-y:visible}
}
@media (max-width:700px){
.mk-toggle,.btn{height:44px}
.seg .s{min-width:44px;height:44px;justify-content:center}
.seg .s .lbl,.seg .s kbd{display:none}
.pop{position:fixed;left:0!important;right:0;bottom:0;top:auto!important;width:auto;max-width:none;border-radius:12px 12px 0 0}
}
`;
