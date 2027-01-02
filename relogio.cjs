const fs=require("fs");
const w="src/services/WhatsAppSessionService.ts", i="src/bot/index.ts";
let s=fs.readFileSync(w,"utf8"), t=fs.readFileSync(i,"utf8");
const d="private dispatchMessage(rawMessage: WAMessage): void {";
const c="public async close(): Promise<void> {";
const h="if (/^\\/apagarmensagem(?:\\s|$)/i.test(texto)) {";
const m="'/apagarmensagem': 'apagarmensagem',";
if(s.includes("definirLimpezaAutomatica")){console.log("JA APLICADO")}
else if(!s.includes(d)||!s.includes(c)||!s.includes("limparConversas")||!t.includes(h)||!t.includes(m)){console.log("NAO ACHEI");process.exit(1)}
else{
const metodos=String.raw`private relogio: ReturnType<typeof setInterval> | null = null;
  private relogioLido = false;

  private arquivoRelogio(): string {
    return 'data/limpeza-' + this.options.sessionName + '.json';
  }

  private ligarRelogio(minutos: number): void {
    if (this.relogio) clearInterval(this.relogio);
    this.relogio = null;
    if (minutos <= 0) return;
    this.relogio = setInterval(() => {
      this.limparConversas()
        .then(resultado => console.log('Limpeza automática: ' + resultado))
        .catch(erro => console.error('Erro na limpeza automática:', erro));
    }, minutos * 60 * 1000);
  }

  private retomarRelogio(): void {
    if (this.relogioLido) return;
    this.relogioLido = true;
    try {
      this.ligarRelogio(JSON.parse(readFileSync(this.arquivoRelogio(), 'utf8')).minutos);
    } catch {}
  }

  public definirLimpezaAutomatica(minutos: number): string {
    if (!Number.isInteger(minutos) || (minutos !== 0 && (minutos < 5 || minutos > 1440))) {
      return '⏱️ Use /apagarmensagem MINUTOS (de 5 a 1440). Para desligar: /apagarmensagem 0';
    }
    mkdirSync('data', { recursive: true });
    writeFileSync(this.arquivoRelogio(), JSON.stringify({ minutos }));
    this.relogioLido = true;
    this.ligarRelogio(minutos);
    return minutos === 0
      ? '⛔ Limpeza automática desligada.'
      : '✅ Vou limpar as conversas dos grupos a cada ' + minutos + ' minutos.';
  }

  `;
const trata=String.raw`if (/^\/(?:apagar|excluir)mensagem(?:\s|$)/i.test(texto)) {
    const minutos = Number(texto.trim().split(/\s+/)[1] ?? NaN);
    await client.sendText(destino, client.definirLimpezaAutomatica(minutos));
    return;
  }
  `;
s=s.replace(d,()=>d+"\n    this.retomarRelogio();")
 .replace(c,()=>metodos+c+"\n    if (this.relogio) clearInterval(this.relogio);");
t=t.replace(m,()=>m+"\n    '/excluirmensagem': 'apagarmensagem',").replace(h,()=>trata+h);
fs.writeFileSync(w,s);fs.writeFileSync(i,t);console.log("CORRIGIDO")}