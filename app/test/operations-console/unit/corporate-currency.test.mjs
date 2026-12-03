/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoCurrencyPayload, DEMO_CHANNELS } from '../../../public/operations-console/console-demo.js';
import { conversionHint, currencyBreakdown, currencyCsv, currencyTable } from '../../../public/operations-console/console-currency.js';
import { currencyReports } from '../../../public/operations-console/data/currency-reports.js';
const payload=(scenario,mode='dashboard',scope=null)=>demoCurrencyPayload(mode,'mtd',scope,scenario);
test('corporate demo combines five orders and calculates a weighted AOV from the combined total', async () => {
  const d=await payload('multi'), r=d.currencyMoney.tiles.orders;
  assert.deepEqual(r.groups.map(g=>[g.currency,g.orders,g.value,g.averageOrderValue]),[['USD',5,'522.7','104.54']]);
  assert.equal(r.converted,true);
  assert.equal(r.original.groups.length,4);
  assert.match(conversionHint(r),/Converted to USD/);
  assert.match(currencyBreakdown(r),/View by currency/);
});
test('corporate basis applies across products, customers, returns, refunds and money flow', async () => {
  const {currencyMoney:r}=await payload('multi');
  for(const report of Object.values(r.tiles)) if(report.status==='complete') assert.ok(report.groups.every(g=>g.currency==='USD'));
  for(const report of Object.values(r.panels)) if(report.status==='complete') assert.ok(report.sections.every(s=>s.currency==='USD'));
  assert.equal(r.panels.pProdRev.sections[0].rows[0].value,'522.7');
  assert.equal(r.panels.pTopSpend.sections[0].rows[0].value,'522.7');
  assert.equal(r.panels.pCust.sections[0].rows[0].customers,1);
  assert.match(currencyCsv(r.panels.pProdRev).cols.join(','),/conversion_basis/);
});
test('conversion supports non-USD corporate currencies and foreign-only selections', async () => {
  const gbp=await payload('corporate-gbp');
  assert.equal(gbp.currencyMoney.tiles.orders.groups[0].currency,'GBP');
  assert.equal(gbp.currencyMoney.tiles.orders.groups[0].value,'418.16');
  const one=await payload('multi-one');
  assert.equal(one.currencyMoney.tiles.orders.groups[0].value,'112.5');
  assert.equal(one.currencyMoney.tiles.orders.converted,true);
});
test('no conversion indication for corporate-only, empty and confirmed single-currency selections', async () => {
  for(const scenario of ['corporate-only','empty','single-gbp','']) {
    const d=await payload(scenario);
    assert.equal(conversionHint(d.currencyMoney?.tiles.orders),'');
  }
  const d=await payload('corporate-only');
  assert.equal(d.currencyMoney.tiles.orders.groups[0].value,'300');
});
test('filters update both corporate totals and original breakdown before aggregation', async () => {
  const d=await payload('multi','dashboard',{channel:DEMO_CHANNELS[0][0]});
  const r=d.currencyMoney.tiles.orders;
  assert.equal(d.tiles.data.orders.cur,3);
  assert.equal(r.groups[0].value,'412.5');
  assert.equal(r.groups[0].averageOrderValue,'137.5');
  assert.deepEqual(r.original.groups.map(g=>g.currency),['EUR','USD']);
});
test('unknown record currency and missing rates withhold complete monetary summaries', async () => {
  for(const scenario of ['unknown','rates-unavailable']) {
    const d=await payload(scenario),r=d.currencyMoney.tiles.orders;
    assert.equal(r.status,'unavailable');
    assert.equal(conversionHint(r),'');
    assert.equal(currencyCsv(d.currencyMoney.panels.pProdRev),null);
    assert.ok(d.tiles.data.orders.cur>0);
  }
});
test('map summaries convert but its order rows and Service summaries retain original values', async () => {
  const d=await demoCurrencyPayload('console','today',null,'multi');
  assert.equal(d.kpis.data.value.groups[0].value,'522.7');
  assert.equal(d.orderPool.find(r=>r.CurrencyIsoCode==='EUR').GrandTotalAmount,90);
  assert.equal(d.currencyMoney.reportingRows,undefined);
  const svc=await payload('multi','service');
  assert.equal(svc.currency.reporting,undefined);
});
test('original and converted reports share source reads and rank after conversion', async () => {
  let calls=0;
  const reports=currencyReports({moneyRows:async({object})=>{calls++;return object==='OrderSummary'?[
    {Id:'1',CurrencyIsoCode:'USD',GrandTotalAmount:100,AccountId:'a',Account:{Name:'A'}},
    {Id:'2',CurrencyIsoCode:'GBP',GrandTotalAmount:90,AccountId:'b',Account:{Name:'B'}},
  ]:[];}});
  const r=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1,GBP:'0.8'}}},{from:null,to:'2026-11-30'}, {and:()=>''});
  assert.equal(r.panels.pTopSpend.sections[0].rows[0].accountId,'b');
  assert.equal(r.tiles.orders.groups[0].value,'212.5');
  assert.equal(r.tiles.orders.groups[0].averageOrderValue,'106.25');
  assert.equal(calls,10,'each distinct source read runs once, not twice');
});

test('missing order amounts cannot turn a converted KPI into a partial total', async () => {
  const reports=currencyReports({moneyRows:async({object})=>object==='OrderSummary'?[
    {Id:'1',CurrencyIsoCode:'USD',GrandTotalAmount:100},
    {Id:'2',CurrencyIsoCode:'USD'},
  ]:[]});
  const r=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1}}},{to:'2026-11-30'}, {and:()=>''});
  assert.equal(r.tiles.orders.status,'unavailable');
  assert.equal(r.tiles.orders.groups,undefined);
});
test('prior-period-only conversion is indicated on comparisons', async () => {
  const reports=currencyReports({moneyRows:async({object,where})=>object==='OrderSummary'?[
    {Id:'1',CurrencyIsoCode:where.includes('2025-12')?'GBP':'USD',GrandTotalAmount:100},
  ]:[]});
  const r=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1,GBP:'0.8'}}},{from:'2026-01-01',to:'2026-01-15',prevFrom:'2025-12-01',prevTo:'2025-12-15'}, {and:()=>''});
  assert.equal(r.tiles.orders.groups[0].value,'100');
  assert.equal(r.tiles.orders.previous[0].value,'125');
  assert.match(conversionHint(r.tiles.orders),/Converted to USD/);
});

test('customer rankings indicate conversion of contributing returns even when orders are corporate-only', async () => {
  for (const [account, expected] of [['a', true], ['unrelated', false]]) {
    const reports = currencyReports({ moneyRows: async ({ object }) => {
      if (object === 'OrderSummary') return [{Id:'1', CurrencyIsoCode:'USD', GrandTotalAmount:100, AccountId:'a', Account:{Name:'A'}}];
      if (object === 'ReturnOrder') return [{Id:'2', CurrencyIsoCode:'GBP', GrandTotalAmount:8, AccountId:account, Account:{Name:'A'}}];
      return [];
    } });
    const report = await reports.dashboardMoney({mode:'multi', reporting:{status:'complete',currency:'USD',rates:{USD:1,GBP:'0.8'}}}, {to:'2026-11-30'}, {and:()=>''});
    assert.equal(report.tiles.orders.converted, false);
    for (const key of ['pTopSpend', 'pTopOrders']) {
      const ranking = report.panels[key];
      assert.equal(ranking.converted, expected);
      assert.deepEqual(ranking.sections[0].rows[0].convertedFields, { value: false, returned: expected });
      assert.equal(ranking.sections[0].rows[0].returned, expected ? '10' : '0');
      assert.equal(Boolean(conversionHint(ranking)), expected);
    }
  }
});

test('a converted return outside the displayed customer ranking does not add a misleading hint', async () => {
  const orders = Array.from({length:11}, (_,i)=>({Id:String(i),AccountId:String(i),Account:{Name:'A'+String(i).padStart(2,'0')},CurrencyIsoCode:'USD',GrandTotalAmount:100}));
  const reports = currencyReports({moneyRows:async({object})=>object==='OrderSummary'?orders:object==='ReturnOrder'?[{AccountId:'10',CurrencyIsoCode:'GBP',GrandTotalAmount:8}]:[]});
  const result = await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1,GBP:'0.8'}}},{to:'2026-11-30'},{and:()=>''});
  for (const id of ['pTopSpend','pTopOrders']) {
    assert.equal(result.panels[id].sections[0].rows.length,10);
    assert.equal(result.panels[id].converted,false);
  }
  assert.equal(result.panels.pTopRet.converted,true);
});


test('amount conversion metadata distinguishes corporate and foreign rows and current versus prior product revenue', async () => {
  const reports = currencyReports({ moneyRows: async ({ object, where }) => {
    if (object === 'OrderSummary') return [
      { Id: '1', CurrencyIsoCode: 'USD', GrandTotalAmount: 100, AccountId: 'a', Account: { Name: 'A' } },
      { Id: '2', CurrencyIsoCode: 'GBP', GrandTotalAmount: 80, AccountId: 'b', Account: { Name: 'B' } },
    ];
    if (object === 'OrderItemSummary') return [{ CurrencyIsoCode: where.includes('2025-12') ? 'GBP' : 'USD', TotalPrice: 80, QuantityOrdered: 1 }];
    return [];
  } });
  const result = await reports.dashboardMoney({ mode: 'multi', reporting: { status: 'complete', currency: 'USD', rates: { USD: 1, GBP: '0.8' } } },
    { from: '2026-01-01', to: '2026-01-15', prevFrom: '2025-12-01', prevTo: '2025-12-15' }, { and: () => '' });
  const rows = result.panels.pTopSpend.sections[0].rows;
  assert.equal(rows.find((row) => row.accountId === 'a').convertedFields.value, false);
  assert.equal(rows.find((row) => row.accountId === 'b').convertedFields.value, true);
  const product = result.panels.pProdSum;
  assert.deepEqual(product.sections[0].rows[0].convertedFields, { value: false, prior: true });
  const html = currencyTable(product, { mode: 'multi' });
  assert.match(html, /<td>USD 80.00<\/td><td>USD 100.00<button/);
});

test('every dashboard currency report renders exact original exports and hints only for converted monetary fields', async () => {
  for (const scenario of ['multi', 'corporate-gbp', 'corporate-only', 'converted-returns', 'conversion-balances']) {
    const d = await payload(scenario);
    assert.equal(Object.keys(d.currencyMoney.panels).length, 14);
    for (const [id, report] of Object.entries(d.currencyMoney.panels)) {
      assert.equal(report.status, 'complete', scenario + ':' + id);
      const main = currencyTable({ ...report, original: undefined }, d.currency);
      let expected = 0;
      for (const section of report.sections) {
        if (section.totalBalance != null && section.balanceConverted) expected++;
        for (const row of section.rows) for (const column of section.columns) {
          if (column.money && row[column.key] != null && row.convertedFields[column.key]) expected++;
        }
      }
      assert.equal((main.match(/currency-info currency-conversion/g) || []).length, expected, scenario + ':' + id);
      assert.doesNotMatch(currencyTable(report.original, d.currency), /currency-info|<details/);
      const original = currencyCsv(report.original);
      if (original) {
        assert.deepEqual(original.rows, report.original.sections.flatMap((section) => section.rows.map((row) => [section.currency, ...section.columns.map((column) => row[column.key] ?? null)])));
        assert.ok(!original.cols.includes('conversion_basis'));
      }
    }
  }
});


test('foreign products outside the displayed top ten do not label an unconverted ranking export as converted', async () => {
  const lines = Array.from({ length: 11 }, (_, index) => ({
    Product2Id: String(index), Product2: { Name: 'Product ' + index }, CurrencyIsoCode: index === 10 ? 'GBP' : 'USD',
    QuantityOrdered: index === 10 ? 1 : 10, TotalPrice: index === 10 ? 1 : 100,
  }));
  const reports = currencyReports({ moneyRows: async ({ object }) => object === 'OrderItemSummary' ? lines : [] });
  const result = await reports.dashboardMoney({ mode: 'multi', reporting: { status: 'complete', currency: 'USD', rates: { USD: 1, GBP: '0.8' } } }, { to: '2026-11-30' }, { and: () => '' });
  for (const id of ['pProdTop', 'pProdRev']) {
    const report = result.panels[id];
    assert.equal(report.sections[0].rows.length, 10);
    assert.equal(report.converted, false);
    assert.ok(currencyCsv(report).rows.every((row) => row.at(-1) === 'Original amounts; no currency conversion'));
    assert.doesNotMatch(currencyTable(report, { mode: 'multi' }), /currency-info/);
  }
});

test('converted order, product and account totals round the final exact sum, not individual converted rows', async () => {
  const reports=currencyReports({moneyRows:async({object})=>Array.from({length:3},(_,index)=>({Id:String(index),AccountId:'a',Account:{Name:'A'},Product2Id:'p',Product2:{Name:'P'},CurrencyIsoCode:'EUR',GrandTotalAmount:'10.03',TotalPrice:'10.03',QuantityOrdered:1})).filter(()=>['OrderSummary','OrderItemSummary'].includes(object))});
  const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'GBP',rates:{EUR:'1.2'}}},{to:'2026-11-30'},{and:()=>''});
  assert.equal(result.tiles.orders.groups[0].value,'25.08');
  assert.equal(result.tiles.orders.groups[0].averageOrderValue,'8.36');
  for(const id of ['pProdRev','pTopSpend']) assert.equal(result.panels[id].sections[0].rows[0].value,'25.08');
  assert.equal(currencyCsv(result.panels.pProdRev).rows[0][3],'25.08');
});

test('failed refunds and unused null line fields cannot suppress usable metric amounts', async () => {
  const reports=currencyReports({moneyRows:async({object})=>{
    if(object==='Refund') return [{CurrencyIsoCode:'USD',Amount:10,Status:'Processed'},{CurrencyIsoCode:'EUR',Amount:7,Status:'Failed'}];
    if(object==='OrderItemSummary') return [{CurrencyIsoCode:'USD',TotalLineAmount:null,TotalPrice:100,UnitPrice:null,TotalLineAdjustmentAmount:null,QuantityOrdered:1}];
    return [];
  }});
  const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1}}},{to:'2026-11-30'},{and:()=>''});
  assert.equal(result.panels.pRetOut.sections[0].rows[0].value,'10');
  assert.equal(result.panels.pMoney.sections[0].rows.find(row=>row.name==='Refunded').value,'10');
  assert.equal(result.panels.pProdRev.sections[0].rows[0].value,'100');
  const bad=currencyReports({moneyRows:async({object})=>{
    if(object==='Refund') return [{CurrencyIsoCode:'EUR',Amount:7,Status:'Processed'}];
    if(object==='Invoice') return [{CurrencyIsoCode:'USD',ReferenceEntityId:'a',TotalAmountWithTax:20,Balance:5},{CurrencyIsoCode:'EUR',ReferenceEntityId:'b',TotalAmountWithTax:100,Balance:30}];
    return [];
  }});
  const failed=await bad.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1}}},{to:'2026-11-30'},{and:()=>''});
  assert.equal(failed.panels.pRetOut.sections[0].rows[0].value,null);
  assert.equal(currencyCsv(failed.panels.pRetOut),null);
  assert.equal(failed.panels.pUnpaid.sections[0].totalBalance,null);
  assert.equal(currencyCsv(failed.panels.pUnpaid),null);
  assert.doesNotMatch(currencyTable(failed.panels.pUnpaid).split('<details')[0],/Open balance:/);
});

test('original customer and product breakdowns include the converted winner even when eleventh in each source currency', async () => {
  const rows=[...['USD','EUR'].map(CurrencyIsoCode=>({AccountId:'combined',Account:{Name:'Combined'},Product2Id:'combined',Product2:{Name:'Combined'},CurrencyIsoCode,GrandTotalAmount:100,TotalPrice:100,QuantityOrdered:10})),...['USD','EUR'].flatMap(CurrencyIsoCode=>Array.from({length:10},(_,index)=>({AccountId:CurrencyIsoCode+index,Account:{Name:CurrencyIsoCode+index},Product2Id:CurrencyIsoCode+index,Product2:{Name:CurrencyIsoCode+index},CurrencyIsoCode,GrandTotalAmount:110,TotalPrice:110,QuantityOrdered:11})))];
  const reports=currencyReports({moneyRows:async({object})=>['OrderSummary','OrderItemSummary'].includes(object)?rows:[]});
  const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'GBP',rates:{USD:1,EUR:1}}},{to:'2026-11-30'},{and:()=>''});
  for(const id of ['pTopSpend','pProdTop','pProdRev']) {
    const report=result.panels[id];
    assert.equal(report.sections[0].rows[0].name,'Combined');
    assert.equal(report.original.sections.filter(section=>section.rows.some(row=>row.name==='Combined')).length,2);
    assert.ok(currencyCsv(report.original).rows.some(row=>row.includes('Combined')));
    const shown=new Set(report.sections.flatMap(section=>section.rows.map(row=>row.name)));
    assert.ok(report.original.sections.every(section=>section.rows.every(row=>shown.has(row.name))));
  }
});

test('return lookup access grows with the rows rather than accounts multiplied by returns', async () => {
  const count=500;
  let accesses=0;
  const orders=Array.from({length:count},(_,index)=>({Id:String(index),AccountId:String(index),Account:{Name:'A'+index},CurrencyIsoCode:'USD',GrandTotalAmount:100}));
  const returns=orders.map(order=>({...order,get AccountId(){accesses++;return order.AccountId;},GrandTotalAmount:10}));
  const reports=currencyReports({moneyRows:async({object})=>object==='OrderSummary'?orders:object==='ReturnOrder'?returns:[]});
  const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1}}},{to:'2026-11-30'},{and:()=>''});
  assert.equal(result.panels.pTopSpend.sections[0].rows[0].returned,'10');
  assert.ok(accesses<count*20,`indexed lookup accessed account keys ${accesses} times`);
});

test('rate outages preserve a combined shopper count ranking and withhold its monetary export', async () => {
  const reports=currencyReports({moneyRows:async({object})=>object==='OrderSummary'?[
    {AccountId:'a',Account:{Name:'A'},CurrencyIsoCode:'USD',GrandTotalAmount:100},
    {AccountId:'a',Account:{Name:'A'},CurrencyIsoCode:'GBP',GrandTotalAmount:80},
    {AccountId:'b',Account:{Name:'B'},CurrencyIsoCode:'USD',GrandTotalAmount:50},
  ]:[]});
  const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'unavailable'}},{to:'2026-11-30'},{and:()=>''});
  const report=result.panels.pTopOrders;
  assert.equal(report.status,'complete');
  assert.equal(report.monetaryUnavailable,true);
  assert.deepEqual(report.sections[0].rows.map(row=>[row.name,row.orders,row.value]),[['A',2,null],['B',1,null]]);
  assert.equal(currencyCsv(report),null);
  assert.match(currencyTable(report),/Order counts remain available/);
  assert.equal(result.tiles.orders.status,'unavailable');
});

test('current and comparison conversion flags follow the amounts displayed, including zero comparisons', async () => {
  const {currencyComparisonHtml,currencyValueHtml}=await import('../../../public/operations-console/console-currency.js');
  for(const amount of [0,80]) {
    const reports=currencyReports({moneyRows:async({object,where})=>object==='OrderSummary'?[{CurrencyIsoCode:where.includes('2025-12')?'GBP':'USD',GrandTotalAmount:where.includes('2025-12')?amount:100}]:[]});
    const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1,GBP:'0.8'}}},{from:'2026-01-01',to:'2026-01-15',prevFrom:'2025-12-01',prevTo:'2025-12-15'},{and:()=>''});
    const report=result.tiles.orders;
    assert.doesNotMatch(currencyValueHtml(report),/currency-info/);
    assert.equal(currencyComparisonHtml(report).includes('currency-info'),amount!==0);
    if(!amount) assert.match(currencyComparisonHtml(report),/No comparison available/);
  }
});

test('payment percentages require available numerator and denominator amounts while preserving genuine zero percentages', async () => {
  for(const [auth,pay,refund,expectedCapture,expectedRefund] of [
    [100,null,10,'',''],[null,50,10,'','20.0% of captured'],[100,50,null,'50.0% of authorized',''],
    [100,0,0,'0.0% of authorized',''],[100,50,0,'50.0% of authorized','0.0% of captured'],
    [0,50,10,'','20.0% of captured'],
  ]) {
    const amounts={PaymentAuthorization:auth,Payment:pay,Refund:refund};
    const reports=currencyReports({moneyRows:async({object})=>Object.hasOwn(amounts,object)?[{CurrencyIsoCode:amounts[object]===null?'EUR':'USD',Amount:amounts[object]??80,Status:'Processed'}]:[]});
    const result=await reports.dashboardMoney({mode:'multi',reporting:{status:'complete',currency:'USD',rates:{USD:1}}},{to:'2026-12-01'},{and:()=>''});
    const rows=result.panels.pMoney.sections[0].rows;
    assert.equal(rows.find(row=>row.name==='Captured').rate,expectedCapture);
    assert.equal(rows.find(row=>row.name==='Refunded').rate,expectedRefund);
    assert.equal(rows.find(row=>row.name==='Captured').value,pay===null?null:String(pay));
  }
});
