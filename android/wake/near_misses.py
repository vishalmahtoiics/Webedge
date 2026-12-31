# Words that sound a little like the name, said on their own: the case where a wrong wake is most likely.
import clips,features,feat,pickle,random,numpy as np
HI='सासू|आँसू|राजू|जासूस|वास्तु|वापस|वसूल|मासूम|बस|वासना|पासवर्ड|वाह सुनो|बालू|चालू|वही सुनो|वस्तु|सूसू|बासी|पासा|भालू|काजू|साधु|वायु|हाँ सुनो|क्या सुना|वो सुनो|आसान|वसंत|पास आओ|पास|वास|घास|साँस|ख़ास|प्यास|विकास|इतिहास|बकवास|आवाज़|आवाज़ सुनो|वाह|वाह वाह|हाँ|नहीं|अच्छा|सुनो|सुन|सो जा|सूरज|सूप|सुबह|सूखा|जादू|आलू|लड्डू|चाकू|टापू|बाबू|साबुन|कानून|मालूम|आसमान|दासी|हँसो|फँसा|पैसा|वैसा|वैसे|वैसे ही|जैसा|कैसे हो|मौसा|मौसी|भाई सुन|ओ भाई|हेलो|हाय|अरे|अरे सुनो|अरे यार|ओके|यूट्यूब|नाश्ता|रास्ता|वास्ता|वसीयत|विश्वास|नसीब|फ़ासला|मसाला|वासी|भारतवासी|आशु|राशू|बिट्टू|गोलू|छोटू|सोनू|मोनू|पप्पू|राहुल|विशाल|वरुण|विष्णु|शिव|जय शिव|दासू|नासूर|तरबूज़|वज़न|वजह|वादा|वापसी|बासमती'.split('|')
EN="Vase.|Was she?|Lasso.|Wassup.|Boss, sue.|Visa.|Passport.|Password.|What soup?|Was soon.|Tissue.|Wash two.|Fast food.|Va va voom.|Vast.|Virtue.|Assume.|Pursue.|Tofu.|Bazooka.|Was who?|Vacuum.|Awesome.|Us too.|Ask Sue.|Also.|Wa.|Suzy.|Sue.|Soup.|Super.|Seven.|Voice.|Hey.|Hey you.|Okay.|Okay, so.|Hey Siri.|Alexa.|Hey Google.|Yahoo.|Kung fu.|Voodoo.|Who?|Wasabi.|Vegas.|Pass it.|Pasta.|Basil.|Bus.|Buses.|Busy.|Bossy.|Pussycat.|Fussy.|Lassie.|Glass shoe.|Class.|Also Sue.|Watch out.|Watch you.|I saw you.|I saw Sue.|Saw.|Saucer.|Vision.|Issue.|Fossil.|Bamboo.|Shampoo.|Rahul.|Raju.|Sushi.|Vapor.|Voila.".split('|')
clips.short=HI; clips.eshort=EN; clips.SHORT=1
def iso(a):
    clips,reps,seed,split=a; M=feat.sess('melspectrogram.onnx');E=feat.sess('embedding_model.onnx'); r=random.Random(seed); out=[]
    for c in clips:
        for _ in range(reps):
            pre=int(16000*r.uniform(1.6,2.0)); y=np.zeros(pre+len(c)+8000,'f'); y[pre:pre+len(c)]=c
            if r.random()<.2:
                b=features.rd(r.choice(features.FL[split])); q=b[:pre-1600]; y[pre-1600-len(q):pre-1600]+=q*.5/(abs(b).max()+1e-6)
            out.append(feat.embed(features.mix(features.colour(y,r),r,features.FL[split]),M,E).astype('f2'))
    return out
if __name__=='__main__':
    J=[('neg',d,330,2000+i+10*k,0,1) for k,d in enumerate(clips.HI) for i in range(4)]+[('neg',clips.EN,450,2100+i,0,750) for i in range(8)]
    s=clips.many(J); print(len(s),flush=True); pickle.dump(s,open('near.pkl','wb'))
    random.Random(1).shuffle(s); D={'iso_tr':features.go(iso,[(q,2,2200+i,'train') for i,q in enumerate(features.chunks(s,16))])}
    print(sum(map(len,D['iso_tr']))*.08/3600); pickle.dump(D,open('iso.pkl','wb'))
