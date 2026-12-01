export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(value);
export async function api(url,data){
  const response=await fetch(url,data===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json();if(!response.ok)throw new Error(result.error||'処理できませんでした');return result;
}
const selectOptions=(rows,value,key='code',label='name')=>rows.map(row=>`<option value="${esc(row[key])}" ${row[key]===value?'selected':''}>${esc(row[label])}</option>`).join('');
export class EntryLines{
  constructor(element,options,{template=false,onchange=()=>{}}={}){this.element=element;this.options=options;this.template=template;this.onchange=onchange;this.lines=[];
    element.addEventListener('change',event=>{const row=event.target.closest('[data-line]');if(!row)return;this.read();if(event.target.name==='account_id'){this.lines[Number(row.dataset.line)].sub_account_key=null;this.render();}this.onchange();});
    element.addEventListener('input',()=>this.onchange());
    element.addEventListener('click',event=>{const button=event.target.closest('[data-remove]');if(!button)return;this.read();this.lines.splice(Number(button.dataset.remove),1);this.render();this.onchange();});
  }
  set(lines){this.lines=structuredClone(lines);this.render();this.onchange();}
  add(side){this.read();this.lines.push({side,account_id:'',sub_account_key:null,tax_code:'UNSPECIFIED',invoice_class:'INVOICE_KIND_NOT_TARGET',amount_type:'remainder',amount_yen:'',debit_yen:0,credit_yen:0});this.render();this.onchange();}
  read(){
    this.lines=[...this.element.querySelectorAll('[data-line]')].map(row=>{
      const get=name=>row.querySelector(`[name="${name}"]`).value;
      const amount=get('amount_yen').replaceAll(',','');
      return {side:get('side'),account_id:Number(get('account_id')),sub_account_key:get('sub_account_key')||null,tax_code:get('tax_code'),invoice_class:get('invoice_class'),memo:get('memo'),
        ...(this.template?{amount_type:get('amount_type'),amount_yen:amount}:{debit_yen:get('side')==='debit'?amount:0,credit_yen:get('side')==='credit'?amount:0})};
    });return this.lines;
  }
  render(){
    this.element.innerHTML=`<div class="table-scroll"><table class="journal-table entry-lines"><thead><tr><th>借貸</th><th>勘定科目・補助科目</th><th>${this.template?'金額の決め方':'金額（税込・円）'}</th><th>税区分・インボイス</th><th>行の摘要</th><th></th></tr></thead><tbody>${this.lines.map((line,index)=>{
      const subs=this.options.subAccounts.filter(row=>row.account_id===Number(line.account_id));
      const tax=this.options.taxes.find(row=>row.code===line.tax_code);
      const side=line.side||(line.credit_yen>0?'credit':'debit'),amount=this.template?(line.amount_yen??''):(line.debit_yen||line.credit_yen||'');
      return `<tr data-line="${index}"><td><select name="side" aria-label="${index+1}行目の借貸"><option value="debit" ${side==='debit'?'selected':''}>借方</option><option value="credit" ${side==='credit'?'selected':''}>貸方</option></select></td>
        <td><select name="account_id" aria-label="${index+1}行目の勘定科目"><option value="">科目を選択</option>${selectOptions(this.options.accounts,Number(line.account_id),'id')}</select>
        <select name="sub_account_key" aria-label="${index+1}行目の補助科目"><option value="">補助科目なし</option>${selectOptions(subs,line.sub_account_key,'key')}</select></td>
        <td>${this.template?`<select name="amount_type" aria-label="${index+1}行目の金額指定"><option value="remainder" ${!line.amount_type||line.amount_type==='remainder'?'selected':''}>貸借を合わせる残額</option><option value="source" ${line.amount_type==='source'?'selected':''}>元明細額</option><option value="fixed" ${line.amount_type==='fixed'?'selected':''}>固定金額</option></select>`:''}
          <input name="amount_yen" inputmode="numeric" value="${esc(amount)}" aria-label="${index+1}行目の金額" placeholder="${this.template?'固定金額の場合に入力':'0'}"></td>
        <td><select name="tax_code" aria-label="${index+1}行目の税区分">${this.options.taxes.map(row=>`<option value="${esc(row.code)}" ${row.code===line.tax_code?'selected':''}>${esc(row.name)}${row.review_required?'（旧税率・確認）':row.available?'':'（要確認）'}</option>`).join('')}</select>
          <select name="invoice_class" aria-label="${index+1}行目のインボイス区分">${selectOptions(this.options.invoices,line.invoice_class)}</select>${tax&&!tax.available?'<small class="error">確定・ルール有効化の前に税区分を確認</small>':''}</td>
        <td><input name="memo" maxlength="500" value="${esc(line.memo)}" aria-label="${index+1}行目の摘要"></td>
        <td><button type="button" class="secondary" data-remove="${index}" aria-label="${index+1}行目を削除">削除</button></td></tr>`;
    }).join('')}</tbody></table></div>`;
  }
}
export function sourceSummary(source){return source?`<strong>${esc(source.occurred_on)} · ${esc(source.description)} · ${yen(source.amount_yen)}</strong><p>${esc(source.source_account)}${source.excluded?' · 計算対象外・振替':''}</p><small>${source.binding?'取込口座の対応設定あり':'口座の対応は未設定です。科目・補助科目を確認してください。'}</small>`:'元明細を使わない手入力の仕訳です。';}
