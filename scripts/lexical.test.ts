import {expect,test} from 'bun:test';
import {lexicalHtml, assertLexicalSnapshot, selectLexicalTokenExpr} from './lexical';
test('Lexical uses native code and divider HTML, only images retain tokens',()=>{
 const html=lexicalHtml([{kind:'heading',level:2,text:'标题',token:'XAP-H'}, {kind:'code',lang:'js',text:'a < b\nend',token:'XAP-CODE'}, {kind:'hr',token:'XAP-HR'}, {kind:'image',path:'x.png',raw:'',token:'XAP-IMG'}]);
 expect(html).toBe('<h2>标题</h2><pre>a &lt; b\nend</pre><hr><p>XAP-IMG</p>');
});
test('saved audit rejects missing, reordered, truncated or placeholder blocks',()=>{
 const article={title:'标题',coverImage:null,blocks:[{kind:'paragraph',text:'完整正文',runs:[{text:'完整正文'}]},{kind:'code',text:'a\nb',lang:'',token:'XAP-CODE'}]} as any;
 const snap={title:'标题',blocks:[{kind:'P',text:'完整正文'},{kind:'CODE',text:'a\nb'}],links:[],cover:false,imagesReady:true};
 expect(()=>assertLexicalSnapshot(article,snap)).not.toThrow();
 for(const blocks of [snap.blocks.slice(0,1),snap.blocks.toReversed(),[{kind:'P',text:'完整'},{kind:'CODE',text:'a\nb'}],[{kind:'P',text:'XAP-IMG'},{kind:'CODE',text:'a\nb'}]]) expect(()=>assertLexicalSnapshot(article,{...snap,blocks})).toThrow();
 expect(()=>assertLexicalSnapshot(article,{...snap,imagesReady:false})).toThrow();
});
test('Lexical token selector uses substring range selection rather than strict equality',()=>{
 const expr=selectLexicalTokenExpr('XAP-IMG-1');
 expect(expr).toContain('indexOf(tok)');
 expect(expr).toContain('r.setStart(n, idx)');
 expect(expr).toContain('s.toString() === tok');
});
