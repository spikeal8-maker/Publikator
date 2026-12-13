import assert from 'node:assert/strict';
import {parseSearch,searchInternet} from '../dist/owner-ai-web.js';

const query='полярное сияние причины';
const wiki='ru.wikipedia.org';
const pages=[
  {pageid:1,title:'Юпитер',extract:'Тяжёлая планета'},
  {pageid:2,title:'Полярное сияние (компания)',extract:'Добыча нефти'},
  {pageid:3,title:'Полярное сияние',extract:'Возникает при взаимодействии заряженных частиц с атмосферой.'},
];
const result=await searchInternet(query,async url=>{
  if(url.hostname===wiki){
    assert.equal(url.searchParams.get('gsrsearch'),'полярное сияние');
    return parseSearch(wiki,JSON.stringify({query:{pages}}));
  }
  assert.equal(url.searchParams.get('q'),query);
  if(url.hostname==='www.bing.com')return Array.from({length:8},(_,i)=>({title:'Инструкция по эксплуатации телевизора '+i,content:'Экран',url:url.href}));
  throw Error('unavailable');
});
assert.equal(result.results.length,2);
assert.equal(result.results[0].title,'Полярное сияние');
assert.match(result.results[0].content,/заряженных/);
assert.deepEqual(result.unresponsive_engines,[1]);
assert.deepEqual(parseSearch(wiki,'{"batchcomplete":true}'),[]);
assert.throws(()=>parseSearch(wiki,'{"error":{}}'));
const irrelevant=await searchInternet('расписание электричек',async url=>[{title:'Рецепты',content:'Каша',url:url.href}]);
assert.equal(irrelevant.results.length,0);
assert.deepEqual(irrelevant.unresponsive_engines,[]);
const direct=await searchInternet('https://example.org/',async url=>[{title:'Test',content:'Article',url:url.href}]);
assert.equal(direct.results.length,1);
console.log('AI-SEARCH relevance PASS');
