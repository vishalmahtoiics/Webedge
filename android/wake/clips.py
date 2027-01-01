import glob, random, numpy as np, sherpa_onnx as so
from concurrent.futures import ProcessPoolExecutor
def tts(d):
    m=glob.glob(f'{d}/*.onnx')[0]
    return so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(vits=so.OfflineTtsVitsModelConfig(model=m,tokens=f'{d}/tokens.txt',data_dir=f'{d}/espeak-ng-data'),num_threads=1)))
HI=['vits-piper-hi_IN-pratham-medium','vits-piper-hi_IN-rohan-medium','vits-piper-hi_IN-priyamvada-medium']; EN='vits-piper-en_US-libritts_r-medium'
SHORT=.4
WH=['वासु','वासू','वासु।','वासु!','वासु?','हे वासु','ओ वासु','अरे वासु','ओके वासु']
WE=['Vaasoo.','Vahsoo!','Vaasoo?','Vaasu.','Hey, Vaasoo!','Okay Vaasoo.','Vaassoo.','Waasoo.']
subj='मैं|वो|हम|तुम|राजू|सासू माँ|जासूस|मेरा भाई|वासुदेव|विश्वास|पापा|सुनील|सूरज|दीदी'.split('|')
mid='आज|कल शाम को|बस स्टॉप पर|वापस|बाज़ार से|वास्तु के हिसाब से|आँसू पोंछकर|मासूम बच्चे के साथ|ऑफिस में|वहाँ से|सुबह सुबह|फ़ोन पर|वसूली करके|हँसते हुए|यूट्यूब पर|पैसा देकर'.split('|')
end='आ रहा है|चला गया|बैठा था|गाना सुन रहे हैं|काम कर रही है|खाना खाएँगे|सो गया क्या|बात करना चाहता है|घर जाएगा|देखो ना|पानी पी लो|सब ठीक है|बहुत मज़ा आया|मुझे बता देना|वापस आ जाओ|सूप बनाया'.split('|')
short='सासू|आँसू|राजू|जासूस|वास्तु|वापस|वसूल|मासूम|बस|वासना|पासवर्ड|वाह सुनो|बालू|चालू|वही सुनो|वस्तु|सूसू|बासी|पासा|भालू|काजू|साधु|वायु|हाँ सुनो|क्या सुना|वो सुनो'.split('|')
es='He|She|The visa office|My cousin|Sue|The bus|Lasso|Your boss|Miss Watson|The vast sea|Tofu|The lawsuit|Somebody|Raju|Tissue paper'.split('|')
em='was soon|passed through|will wash two|has also seen|said what suits|could not lose|wants to sue|asked who saw|watches|pursued|always uses|knows about'.split('|')
ee='the answer.|a new vase.|two bus tickets.|us all.|the washroom.|the tablet.|our house in the city.|some tasty soup.|the music video.|it, and so what.|the weather report.|her shoes.'.split('|')
eshort='Vase.|Was she?|Lasso.|Wassup.|Boss, sue.|Visa.|Passport.|What soup?|Was soon.|Tissue.|Wash two.|Fast food.|Va va voom.|Vast.|Virtue.|Assume.|Pursue.|Tofu.|Bazooka.|Was who?|Vaso.|Vacuum.'.split('|')
def res(y,sr,f=1.0):
    n=int(len(y)*16000/sr/f); return np.interp(np.linspace(0,len(y)-1,n),np.arange(len(y)),y).astype('f')
def trim(y,th=.02):
    i=np.where(abs(y)>th*abs(y).max())[0]; return y[max(0,i[0]-160):i[-1]+320] if len(i) else y
def job(a):
    kind,d,n,seed,lo,hi=a; r=random.Random(seed); t=tts(d); en=d==EN; out=[]; 
    for _ in range(n):
        if kind=='pos': x=r.choice(WE if en else WH)
        elif r.random()<SHORT: x=r.choice(eshort if en else short)
        else: x=' '.join(r.choice(z) for z in ((es,em,ee) if en else (subj,mid,end)))
        s=r.randrange(lo,hi) if en else 0
        g=t.generate(x,sid=s,speed=r.uniform(.8,1.35))
        if not g.samples: continue
        y=trim(res(np.array(g.samples,'f'),g.sample_rate,r.uniform(.9,1.1) if en else r.uniform(.82,1.22)))
        out.append((y*.7/max(1e-3,abs(y).max())).astype('f'))
    return out
def many(J):
    with ProcessPoolExecutor(4) as p: return [y for l in p.map(job,J) for y in l]
if __name__=='__main__':
    import pickle,time; t0=time.time()
    S={}
    # test: libritts speakers 750-903 and the voice "pratham"
    P,R,V=HI
    S['pos_tr']=many([('pos',EN,170,i,0,750) for i in range(12)]+[('pos',d,170,100+i,0,1) for i in range(5) for d in (R,V)])
    S['pos_te_en']=many([('pos',EN,60,900+i,750,904) for i in range(4)]); S['pos_te_hi']=many([('pos',P,60,950+i,0,1) for i in range(4)])
    S['pos_extra']=many([('pos',P,170,970+i,0,1) for i in range(5)])
    print(time.time()-t0,{k:len(v) for k,v in S.items()},flush=True); pickle.dump(S,open('clips_pos.pkl','wb'))
    S['neg_tr']=many([('neg',EN,170,200+i,0,750) for i in range(8)]+[('neg',d,170,300+i,0,1) for i in range(6) for d in (R,V)])
    S['neg_te']=many([('neg',EN,60,980+i,750,904) for i in range(4)]+[('neg',P,60,990+i,0,1) for i in range(4)])
    print(time.time()-t0,{k:(len(v),round(sum(map(len,v))/16000/60,1)) for k,v in S.items()})
    pickle.dump(S,open('clips.pkl','wb'))
