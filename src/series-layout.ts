import sharp from 'sharp';
import { OwnerAutomationError } from './owner-automation.js';

type Slide = { headline: string; caption: string };
const ink = '#062f31';
const paper = '#fffbee';
const lime = '#d7fe71';

// Text is user/model data. Only the fixed surrounding span may contain Pango markup.
function plain(value: string) {
  return value.replace(/[\u0000-\u001f]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function label(value: string, color: string, bold: boolean, start: number, min: number, height: number, width=1060) {
  for (let size=start; size>=min; size-=2) {
    const { data, info } = await sharp({ text: {
      text: '<span foreground="'+color+'">'+plain(value)+'</span>',
      font: 'DejaVu Sans '+(bold?'Bold ':'')+size, rgba:true, dpi:72,
      width, wrap:'word-char', spacing:6
    }}).png().toBuffer({resolveWithObject:true});
    if (info.width<=width && info.height<=height) return {input:data,height:info.height};
  }
  throw new OwnerAutomationError('CARD_OVERFLOW','Сократите текст карточки. Текст не был обрезан.',422);
}

export async function cardLayout(slide:Slide, index:number, count:number, tall:boolean) {
  const height=tall?1500:1200;
  const imageHeight=tall?860:650;
  const inverse=index%2===1;
  const background=inverse?paper:ink;
  const foreground=inverse?ink:paper;
  const accent=inverse?'#116050':lime;
  const title=await label(slide.headline,accent,true,80,40,tall?227:172);
  const caption=await label(slide.caption,foreground,false,tall?50:46,32,tall?194:165);
  const page=await label(String(index+1).padStart(2,'0')+' / '+String(count).padStart(2,'0'),accent,true,32,28,44,220);
  const top=104+imageHeight+44;
  const progress=await sharp({create:{width:Math.round(780*(index+1)/count),height:8,channels:3,background:accent}}).png().toBuffer();
  const attachments=[
    {input:progress,top:48,left:70},
    {input:page.input,top:36,left:958},
    {input:title.input,top,left:70},
    {input:caption.input,top:top+title.height+30,left:70}
  ];
  return async (picture:Buffer)=>{
    const hero=await sharp(picture,{limitInputPixels:40000000}).rotate().resize(1200,imageHeight,{fit:'cover',position:'centre'}).png().toBuffer();
    return sharp({create:{width:1200,height,channels:3,background}})
      .composite([{input:hero,top:104,left:0},...attachments]).jpeg({quality:94}).toBuffer();
  };
}
