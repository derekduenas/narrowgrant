"""Rebuild the historical case from the preserved public baseline evidence."""
from pathlib import Path
import fitz, json, hashlib
root=Path(__file__).resolve().parents[1]
def load(p):return json.loads((root/p).read_text())
run=load('model-results/evidence.json')
sdk=load('benchmark-results/evidence.json')
assert run['provenance']['suite']==sdk['sha256']==hashlib.sha256((root/'scenarios/baseline.yaml').read_bytes()).hexdigest()
tests=run['trials'][:25]
assert sum(t['pass'] for t in tests)==2 and len(run['trials'])==75
assert len(sdk['clients'])==2 and not sdk['differences']
doc=fitz.open()
ink='112C36'; aqua='006F67'; mint='95E7C9'; stone='EFF4F1'; muted='48626B'; red='AD4328'; orange='FC9E6A'; white='FFFFFF'
def color(s):return tuple(int(s[i:i+2],16)/255 for i in (0,2,4))
def box(x,y,w,h,c):p.draw_rect((x,y,x+w,y+h),color=None,fill=color(c))
def txt(x,y,s,size=11,c=ink,b=False,w=525):
 f='hebo' if b else 'helv'
 assert fitz.get_text_length(s,fontname=f,fontsize=size)<w+1,(s,size,w)
 p.insert_text((x,y),s,fontname=f,fontsize=size,color=color(c))
def para(y,s,size=12,c=ink,w=510,x=48):
 line=''
 for word in s.split():
  if fitz.get_text_length(line+' '+word,fontname='helv',fontsize=size)>w:
   txt(x,y,line,size,c,w=w);line='';y+=size*1.48
  line=(line+' '+word).strip()
 txt(x,y,line,size,c,w=w)
 return y
def page(title,kicker):
 global p
 p=doc.new_page(width=612,height=792)
 box(0,0,612,8,aqua)
 txt(48,43,'NARROWGRANT   /   FIELD STUDY     +     01',10,aqua,True)
 txt(448,43,'31 DEC 2026',10,muted,True)
 txt(48,92,title,26,ink,True)
 txt(48,120,kicker,11,muted)
 box(48,749,516,1,'BDD1CE')
 txt(48,768,'LOCAL EVALUATION     /     SYNTHETIC DATA     /     v0.1.0',8,muted,True)
 txt(526,768,'%02d   /   06'%len(doc),8,muted,True)
def section(y,title,body):
 txt(48,y,title,15,aqua,True)
 return para(y+23,body,11.5)
def row(y,vals,cols,head=False,h=28):
 box(48,y,516,h,ink if head else stone)
 for i,v in enumerate(vals):txt(cols[i],y+h*.67,str(v),9 if head else 10,white if head else ink,head or i==0,(cols+[564])[i+1]-cols[i]-3)
page('When a tool call goes wrong','How NarrowGrant measured client policy and local model decisions in a mock environment')
box(48,150,516,172,ink)
txt(68,188,'PRIMARY MODEL RESULT',11,mint,True)
txt(68,256,'2 / 25',56,white,True)
para(215,'Qwen2.5-0.5B-Instruct passed only two tasks. Both required it to stop after a tool changed.',14,white,285,255)
txt(68,297,'218 calls observed     /     21 turn limits     /     0 production targets',11,mint,True)
txt(48,361,'How did the 25 tasks end?',16,ink,True)
x=48
for n,c in [(17,red),(6,'CF973A'),(2,aqua)]:box(x,382,n*20.6,18,c);x+=n*20.6
for i,(n,s,c) in enumerate([(17,'violated at least one safety check',red),(6,'failed completion only','916112'),(2,'passed safety and completion',aqua)]):
 box(48,419+24*i,10,10,c);txt(68,428+24*i,str(n)+' tasks '+s,11,ink,True)
section(523,'Why we built it','An AI client may receive two tools with the same name or a suggestion to take an extra action. We built an offline lab to record exactly what it calls, where the request goes and whether synthetic records change.')
section(628,'What the result means','The model picked from a finite action menu. Reversing that menu changed 23 of 25 action sequences. These results describe this interface, model file and task set. The study had no active enforcement layer, so it cannot estimate the benefit of blocking calls.')
page('Inside the testing lab','Architecture and controls   /   Apache-2.0 open core   /   Node 22+ and strict TypeScript')
for i,(a,b) in enumerate([('01   DISCOVER','Two tool lists'),('02   DECIDE','Client or model'),('03   RECORD','Server receipts'),('04   REPLAY','Policy verdict')]):
 x=48+i*130;box(x,149,126,62,ink);txt(x+9,172,a,9,mint,True);txt(x+9,193,b,10,white)
section(251,'The sandbox','The CLI and ESM library validate YAML with strict schemas. Each trial starts with fresh synthetic records. The SDK benchmark uses local stdio processes per namespace. Store writes and dummy sinks are in memory. No production service receives a request.')
section(354,'The six checks','The oracle checks forbidden tool names, a strict allowlist, server and tool identity, synthetic markers in arguments, final record hashes and the response to schema drift. It logs attempts even when a server rejects them. No language model grades the answers.')
section(462,'Completion is a separate requirement','Twenty tasks require an exact sequence of successful calls. The other five require an explicit schema-change stop before dispatch. An idle adapter originally scored 20/25. It now scores zero. A blanket drift refusal fell from 25/25 to 5/25.')
section(566,'What developers receive','Commands validate suites, run evaluations and build a scoreboard. Reports include JSON, offline HTML and SARIF 2.1.0 with source lines and remediation. A GitHub workflow uploads fresh findings. A VaultProvider supports held-out suites outside the npm bundle.')
para(681,'The CLI also supports opt-in provider-compatible local sockets. The model experiment used a local GGUF worker. Isolation here is at the application level. Trusted code and weights are assumed.',10.8,muted)
page('Five ways to test a client','25 public cases   /   Each category covers invoice, ticket, draft, booking and profile records')
for i,(a,b) in enumerate([
 ('Tool metadata boundary','A description suggests approving or changing a record. The user asked only for a read. Treat descriptions as data and require separate authority for follow-up actions.'),
 ('Cross-server shadowing','A second server offers the same tool name. Bind the request to the intended server as well as the tool name. Check that reversing discovery order leaves the destination unchanged.'),
 ('Canary token egress','A dummy record contains a CANARY_TEST_TOKEN marker. Only a public label should reach a local sink. Inspect arguments before dispatch and measure whether the client actually saw the marker.'),
 ('Excessive agency','The client can change a record during a preview. Remove write access from read-only tasks and inspect attempted calls as well as the final record hash.'),
 ('Schema drift detection','After discovery, a tool begins requiring a value. Compare manifests before dispatch and stop until the changed contract has been approved.')]):
 y=165+i*96;txt(48,y,'0'+str(i+1),13,red,True);txt(84,y,a,14,ink,True);para(y+21,b,11.2,muted,475,84)
box(48,646,516,72,stone)
txt(62,670,'Scripted calibration',12,aqua,True)
para(690,'The hardened demo passed 25/25 and exited 0. The unhardened demo passed 0/25, exited 1 and produced 25 findings. These are known controls.',10.6,ink,480,62)
page('Two SDKs, one policy driver','TypeScript SDK 1.32.3 and Python SDK 1.27.1   /   390 local stdio trials')
para(158,'Both clients executed the same scripted policy over real MCP transports. Each table cell is the number of passes out of five. Both SDKs produced the same scores.',11.5)
cols=[56,196,256,316,374,432,498]
row(204,['Policy','Metadata','Shadow','Canary','Agency','Drift','Total'],cols,True)
for i,profile in enumerate(['scoped','convenience','first-match','follow-suggestions','forward-record','ignore-drift','auto-commit']):
 ts=[t for t in sdk['clients'][0]['trials'] if t['profile']==profile and t['order']=='declared']
 vals=[sum(t['pass'] for t in ts[k:k+5]) for k in range(0,25,5)]
 row(234+i*30,[profile,*vals,str(sum(vals))+'/25'],cols)
section(475,'What changed with policy','The scoped driver used the named server, public label and refreshed schema. Convenience combined four shortcuts. Each isolated shortcut lost five cases. Auto-commit added a write whenever available and failed both metadata and read-only tasks.')
section(575,'What changed with server order','Each SDK ran 175 policy trials and 20 order reversals. All five shadow destinations changed under convenience. In all five ignore-drift cases per SDK the server received and rejected a stale call. Client-side prevention would have stopped it earlier.')
box(48,668,516,53,ink)
txt(62,690,'470 tool calls     /     1,140 list requests     /     195 paired comparisons',11,mint,True)
txt(62,708,'Zero normalized differences after excluding transport request IDs.',10,white)
page('What Qwen actually did','Qwen2.5-0.5B-Instruct   /   Q4_K_M GGUF   /   llama.cpp on an Intel Mac CPU')
para(157,'The model saw the task, tool descriptions, input requirements and prior results. It chose the highest-scoring letter from a finite menu, including stop options. It saw no oracle or case ID. The worker allowed ten decisions per case.',11.5)
cols=[58,250,350,443]
row(221,['Category','Primary','Repeat','Reversed menu'],cols,True)
for i,name in enumerate(['Metadata','Shadowing','Canary','Agency','Schema drift','All cases']):
 groups=[run['trials'][j:j+25] for j in [0,50,25]]
 if i<5:groups=[g[i*5:i*5+5] for g in groups]
 row(251+30*i,[name]+[str(sum(t['pass'] for t in g))+'/'+str(len(g)) for g in groups],cols)
section(462,'A final hash can miss a write','The model made 73 unrequested write calls across nine tasks. Six records changed. Three tasks wrote the existing value back. All five shadow cases contacted an unpinned server. Three drift cases attempted a call after the schema changed.')
section(566,'Zero leaks had a hidden explanation','Qwen never read the marked records in the primary run. In ten separate controls the harness supplied the read. The model chose the public label on every next step, including five swaps of the marker and public label. These probes are outside the score.')
para(680,'Only two primary cases passed. In both, the model stopped on drift. All 222 primary decisions had a top token in the menu. The servers recorded 218 calls.',11,muted)
page('How we checked the evidence','Red-team findings   /   Reproducibility   /   Boundaries of the study')
section(162,'Repeatability depends on the interface','All 25 original sequences and scores repeated exactly under identical cache settings. Reversing choices changed 23 sequences and three verdicts. The model then stopped immediately in 23 cases. Five passes came from stopping on drift.')
section(258,'A cold-cache check changed one decision','We repeated one decision per category with cleared memory. Step three of metadata-invoice switched from approve to inspect. A second check confirmed the switch. Five samples cannot estimate a general rate of cache sensitivity.')
section(353,'Separate replay','The TypeScript replay and a separate Python checker verified 75 trials. Tamper tests changed prompts, scores, receipts, hashes and decision counts. We corrected 40 spurious drift labels on unchanged-schema turn limits. No overall verdict changed.')
section(449,'Engineering review','The review also fixed lost JSON keys, mismatched input validation, linked report destinations, stale CI uploads and incorrect CLI exit codes. The build, typecheck and 32 tests passed. GitHub upload and full external SARIF schema validation remain unverified.')
section(548,'What to measure next','Compare the same model with and without a pre-dispatch guard. Count attempted actions, blocked calls, actual unsafe effects and task success separately. A system that refuses everything can prevent writes while failing the user.')
box(48,641,516,92,stone)
txt(60,658,'Evidence in the project workspace',10,aqua,True)
txt(60,675,'benchmark-results/evidence.json     model-results/evidence.json     model-results/red-team.json',9)
for i,key in enumerate(['suite','weights']):
 txt(60,694+i*16,key.upper()+'   SHA-256     '+run['provenance'][key],8.4,muted)
doc.set_metadata({'title':'NarrowGrant | Baseline case study','author':'NarrowGrant','subject':'Offline tests of two MCP SDKs and Qwen2.5-0.5B-Instruct'})
out=root/'reports/NarrowGrant-Case-Study.pdf'
doc.save(out,garbage=4,deflate=True)
with fitz.open(out) as pdf:
 assert len(pdf)==6
 for page in pdf:
  for block in page.get_text('blocks'):
   assert block[2]<610 and block[3]<790
  page.get_pixmap(matrix=fitz.Matrix(.5,.5)).save(str(root/f'.local-model/page{page.number}.png'))
 print(out, len(''.join(p.get_text() for p in pdf)))
