const fs=require("fs");
const f="src/bot/index.ts";
let s=fs.readFileSync(f,"utf8");
const titulo=s.indexOf("PAINEL DO ADMINISTRADOR");
const ini=s.lastIndexOf("[",titulo);
const fim=s.indexOf("].join(",titulo);
if(s.includes("PAINEL DO ADM*")){console.log("JA APLICADO")}
else if(titulo<0||ini<0||fim<0){console.log("NAO ACHEI");process.exit(1)}
else{
const novo=String.raw`[
        '╔══════════════════╗',
        '   👑 *PAINEL DO ADM*',
        '╚══════════════════╝',
        '',
        '┏━━ 👤 *CLIENTES*',
        '',
        '➕ */cadastrarusuario* NÚMERO DIAS',
        '📲 */parear* NÚMERO',
        '🔑 */gerarkey* NÚMERO',
        '🔄 */renovarusuario* NÚMERO DIAS',
        '🔓 */editarusuario* NÚMERO PERMISSÃO',
        '🗑️ */excluirusuario* NÚMERO',
        '📋 */listarusuarios*',
        '',
        '┏━━ 👥 *GRUPOS*',
        '',
        '🔎 */buscagrupo*\n     No painel do cliente',
        '📋 */listargrupos*\n     Nome, número e status',
        '',
        '┏━━ 🚀 *ENVIO*',
        '',
        '🧪 */disparar*\n     Envia 1 vez para os grupos',
        '▶️ */iniciardisparo*\n     Liga o envio automático',
        '⏹️ */parardisparo*\n     Desliga o envio',
        '⏱️ */tempo* MINUTOS\n     Intervalo entre os envios',
        '🧹 */apagarmensagem* MINUTOS\n     Apaga para todos o que o bot enviou',
        '',
        '┏━━ ⚙️ *SISTEMA*',
        '',
        '🔗 */marcaagua* ativar | desativar | status',
        '♻️ */reiniciar*',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '💡 Use o número com 55 e DDD',
        'Ex.: */cadastrarusuario* 5592999999999 30'
      `;
s=s.slice(0,ini)+novo+s.slice(fim);
fs.writeFileSync(f,s);console.log("CORRIGIDO")}