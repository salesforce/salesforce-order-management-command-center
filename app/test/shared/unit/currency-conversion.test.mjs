/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currencyConversion, convertMoney, convertReportingRows } from '../../../public/shared/currency-conversion.js';
import { reportingCurrencyContext } from '../../../public/shared/data/currency-conversion.js';
const rates = [
  { IsoCode: 'USD', ConversionRate: 1, IsCorporate: true },
  { IsoCode: 'GBP', ConversionRate: '0.8', IsCorporate: false },
  { IsoCode: 'JPY', ConversionRate: '100', IsCorporate: false },
];
const reporting = currencyConversion(rates);
test('Salesforce rate direction converts to corporate currency with decimal precision', () => {
  assert.equal(convertMoney('100', 'GBP', reporting), '125');
  assert.equal(convertMoney('1000', 'JPY', reporting), '10');
  assert.equal(convertMoney('9007199254740993.01', 'USD', reporting), '9007199254740993.01');
  assert.equal(convertMoney('-0.1', 'GBP', reporting), '-0.125');
  assert.equal(convertMoney('0', 'GBP', reporting), '0');
  assert.equal(convertMoney('1', 'GBP', { ...reporting, rates: { GBP: 3 } }), '0.333333333333333333');
});
test('missing, zero, negative and invalid rates or currencies never assume parity', () => {
  for (const rate of [undefined, null, '', 0, -1, 'bad', Infinity])
    assert.equal(convertMoney(100, 'GBP', { ...reporting, rates: { GBP: rate } }), null);
  for (const currency of ['ZZZ', 'usd', undefined]) assert.equal(convertMoney(100, currency, reporting), null);
  assert.equal(convertMoney(null, 'USD', reporting), null);
  assert.equal(convertMoney(1, 'USD', { status: 'unavailable' }), null);
});
test('configuration requires exactly one valid corporate currency with rate one', () => {
  for (const rows of [[], rates.slice(1), [...rates, rates[0]], [{IsoCode:'ZZZ',ConversionRate:1,IsCorporate:true}], [{...rates[0],ConversionRate:2}]])
    assert.throws(() => currencyConversion(rows));
  assert.throws(() => currencyConversion(Object.assign([...rates], { capped: true })));
});
test('report copies convert monetary fields while preserving quantities and original records', () => {
  const rows = [{ Id:'1', CurrencyIsoCode:'GBP', Amount:'100', Quantity:2, Name:'Example' }];
  const result = convertReportingRows(rows, ['Amount'], reporting);
  assert.deepEqual(result[0], { ...rows[0], CurrencyIsoCode:'USD', Amount:'125', reportingConverted:true });
  assert.equal(rows[0].Amount, '100');
  assert.equal(rows[0].CurrencyIsoCode, 'GBP');
  assert.equal(convertReportingRows([{ CurrencyIsoCode:'USD', Amount:100 }], ['Amount'], reporting)[0].reportingConverted, false);
});
test('conversion rejects a whole dataset instead of publishing a partial total', () => {
  for (const row of [{CurrencyIsoCode:'EUR',Amount:10}, {Amount:10}, {CurrencyIsoCode:'USD',Amount:null}])
    assert.throws(() => convertReportingRows([{CurrencyIsoCode:'USD',Amount:1}, row], ['Amount'], reporting));
  assert.throws(() => convertReportingRows([], [], {status:'unavailable'}));
  assert.deepEqual(convertReportingRows([], [], reporting), []);
});
test('single and unknown org discovery never query the multi-currency-only configuration', async () => {
  for (const mode of ['single', 'unknown']) {
    let queries=0;
    const result=await reportingCurrencyContext({currencyContext:async()=>({mode,defaultCurrency:mode==='single'?'GBP':null}),soql:async()=>{queries++;return rates;}});
    assert.equal(queries,0);
    assert.equal(result.mode,mode);
    assert.equal(result.reporting?.status,mode==='single'?undefined:'unavailable');
  }
});
test('report refresh reads current rates and never shares them between orgs or users', async () => {
  let calls=0;
  const k={currencyContext:async()=>({mode:'multi',defaultCurrency:null}),soql:async(q)=>{assert.match(q,/FROM CurrencyType$/);calls++;return rates.map(r=>({...r,ConversionRate:r.IsoCode==='GBP'?String(calls):r.ConversionRate}));}};
  assert.equal((await reportingCurrencyContext(k)).reporting.rates.GBP,'1');
  assert.equal((await reportingCurrencyContext(k)).reporting.rates.GBP,'2');
  const result=await reportingCurrencyContext({...k,soql:async()=>{throw Error('Denied');}});
  assert.deepEqual(result.reporting,{status:'unavailable'});
});

test('merged geographic summaries preserve conversion hints and original breakdowns', async () => {
  const { mergeMoney } = await import('../../../public/shared/currency.js');
  const r=mergeMoney([
    {status:'complete',reportingCurrency:'USD',converted:true,groups:[{currency:'USD',value:'125'}],original:{status:'complete',groups:[{currency:'GBP',value:'100'}]}},
    {status:'complete',reportingCurrency:'USD',converted:false,groups:[{currency:'USD',value:'100'}],original:{status:'complete',groups:[{currency:'USD',value:'100'}]}},
  ]);
  assert.equal(r.groups[0].value,'225');
  assert.equal(r.converted,true);
  assert.deepEqual(r.original.groups.map(g=>[g.currency,g.value]),[['GBP','100'],['USD','100']]);
});

test('exact reporting arithmetic rounds only final totals and averages at currency precision', async () => {
  const { sumMoney, formatMoney, averageMoney, finalizeMoney, multiplyMoney, compareMoney } = await import('../../../public/shared/currency.js');
  const conversion = { status:'complete', currency:'GBP', rates:{EUR:'1.2'} };
  const rows = convertReportingRows(Array.from({length:3},()=>({CurrencyIsoCode:'EUR',Amount:'10.03'})), ['Amount'], conversion, {exact:true});
  const sum = sumMoney(rows.map(row=>row.Amount));
  assert.equal(formatMoney(sum,'GBP',{locale:'en-GB'}),'GBP 25.08');
  assert.equal(finalizeMoney(sum),'25.08');
  assert.equal(averageMoney(sum,3,'GBP'),'8.36');
  assert.equal(finalizeMoney(multiplyMoney(sum,-1)),'-25.08');
  assert.equal(compareMoney(sum,'25.075'),0);
  assert.equal(JSON.stringify({sum}),'{"sum":"25.08"}');
  for(const [currency,amount,expected] of [['JPY','100.5','101'],['KWD','1.2345','1.235']]) {
    const result=convertReportingRows([{CurrencyIsoCode:'EUR',Amount:amount}],['Amount'],{status:'complete',currency,rates:{EUR:1}},{exact:true});
    assert.equal(finalizeMoney(sumMoney(result.map(row=>row.Amount))),expected);
  }
  const thirds=convertReportingRows([{CurrencyIsoCode:'EUR',Amount:1},{CurrencyIsoCode:'EUR',Amount:1},{CurrencyIsoCode:'EUR',Amount:1}],['Amount'],{status:'complete',currency:'USD',rates:{EUR:3}},{exact:true});
  assert.equal(finalizeMoney(sumMoney(thirds.map(row=>row.Amount))),'1');
  const tiny=convertReportingRows([{CurrencyIsoCode:'EUR',Amount:'0.01'},{CurrencyIsoCode:'EUR',Amount:'0.01'}],['Amount'],{status:'complete',currency:'GBP',rates:{EUR:'2.2'}},{exact:true});
  const tinyTotal=sumMoney(tiny.map(row=>row.Amount));
  assert.equal(finalizeMoney(tinyTotal),'0.01');
  assert.equal(averageMoney(tinyTotal,2,'GBP'),'0','averages use the exact total rather than the rounded display total');
});

test('metric conversion can defer unavailable fields without changing strict default validation', () => {
  const rows = [{CurrencyIsoCode:'EUR',Amount:10,Status:'Failed'},{CurrencyIsoCode:'USD',Amount:20,Other:null}];
  const result=convertReportingRows(rows,['Amount','Other'],reporting,{exact:true,deferUnavailable:true});
  assert.equal(result[0].Amount,null);
  assert.equal(result[1].Amount,'20');
  assert.equal(result[1].Other,null);
  assert.throws(()=>convertReportingRows(rows,['Amount','Other'],reporting));
  assert.deepEqual(rows,[{CurrencyIsoCode:'EUR',Amount:10,Status:'Failed'},{CurrencyIsoCode:'USD',Amount:20,Other:null}]);
});

test('geographic pooling retains exact precision across JSON responses and repeated merges', async () => {
  const {groupMoney,mergeMoney,formatMoney}=await import('../../../public/shared/currency.js');
  const context={mode:'multi'};
  const rate={status:'complete',currency:'GBP',rates:{EUR:'1.2'}};
  const rows=convertReportingRows(Array.from({length:3},()=>({CurrencyIsoCode:'EUR',Amount:'10.01'})),['Amount'],rate,{exact:true});
  const wire=value=>JSON.parse(JSON.stringify(value));
  const cities=rows.map(row=>wire({...groupMoney([row],context,'Amount'),reportingCurrency:'GBP',converted:true,original:groupMoney([{CurrencyIsoCode:'EUR',Amount:'10.01'}],context,'Amount')}));
  assert.deepEqual(cities.map(city=>city.groups[0].value),['8.34','8.34','8.34']);
  assert.ok(cities.every(city=>typeof city.groups[0].exactValue.numerator==='string'));
  const total=wire(mergeMoney([wire(mergeMoney(cities.slice(0,2))),cities[2]]));
  assert.equal(total.groups[0].value,'25.03');
  assert.equal(formatMoney(total.groups[0].value,'GBP',{locale:'en-GB'}),'GBP 25.03');
  assert.equal(total.groups[0].value,groupMoney(rows,context,'Amount').groups[0].value);
  assert.equal(total.original.groups[0].value,'30.03');
  assert.equal(mergeMoney([total,cities[0]],true).groups[0].value,'16.68');
});

test('invalid exact aggregation metadata withholds a pooled total instead of silently dropping precision', async () => {
  const {mergeMoney}=await import('../../../public/shared/currency.js');
  for(const exactValue of [{numerator:'1',denominator:'0'},{numerator:'bad',denominator:'1'},{numerator:1,denominator:'2'}]) {
    assert.equal(mergeMoney([{status:'complete',groups:[{currency:'GBP',value:'8.34',exactValue}]}]).status,'unavailable');
  }
});
