# The two phrases that wake him, and what is closest to them: the name alone, and either half with something else.
import clips,features,near_misses,pickle,random,sys,time
HP=['हे वासु','हे, वासु!','हेय वासु','हे वासू','हे वासु।','वासु सुनो','वासु, सुनो!','वासू सुनो','वासु सुनो।','वासु! सुनो!']
EP=['Hey, Vaasoo!','Hey Vaasoo.','Hey Vaasu.','Hey Vahsoo!','Hey, Vaassoo.','Vaasoo soonoh.','Vaasoo, soonoh!','Vahsoo soonoh.','Vaasu soono.','Waasoo, soonoh.']
HN='वासु|वासु|वासु|वासू|वासु!|वासु?|वासु।|वासु कहाँ है|वासु आ गया|वासु ने बोला|वासु को बुलाओ|वासु से पूछो|वासु बहुत अच्छा है|मेरा वासु|ये वासु है|वासु और राजू|वासु सो गया|वासु सोना|वासु सोनू|वासु सुनता है|वासु सूना है|वासु सुबह आया|वासु सुन रहा है|वासु का फ़ोन|वासुदेव सुनो|सुनो वासु|सुनो|सुनो ना|सुनो!|अच्छा सुनो|भाई सुनो|राजू सुनो|बाबू सुनो|सोनू सुनो|मेरी बात सुनो|गाना सुनो|तुम सुनो|पापा सुनो|यार सुनो|सब सुनो|हे राजू|हे बाबू|हे भगवान|हे भाई|हे राहुल|हे सासू|हे राम|हे गूगल|है वासना|हे सुनो|हेलो वासुदेव|हे विशाल|ये राजू|ये साधु|वही सुनो|वापस सुनो|सासू सुनो|आँसू सुनो'.split('|')
EN='Vaasoo.|Vaasoo.|Vaasoo!|Vaasoo?|Vahsoo.|Vaasu.|Vaasoo is here.|Where is Vaasoo?|Vaasoo went home.|Ask Vaasoo.|My friend Vaasoo.|Vaasoo soon.|Vaasoo so no.|Soonoh.|Soonoh Vaasoo.|Raajoo soonoh.|Baaboo soonoh.|Bhai soonoh.|Hey Raajoo.|Hey Baaboo.|Hey Sue.|Hey you.|Hey, who?|Hey there.|Hey Siri.|Hey Google.|Hey Vincent.|Hey, was Sue there?|Hey boss.|Hey, what soup?|Saasoo soonoh.|Hey Lassoo.|Hey Jarvis.|Hey, Vaasoodev.|Hay vase.|They vase two.'.split('|')
def go():
    P,R,V=clips.HI; EN_=clips.EN; S={}; t=time.time()
    clips.WH,clips.WE=HP,EP
    S['pos_tr']=clips.many([('pos',EN_,170,3000+i,0,750) for i in range(12)]+[('pos',d,170,3100+i,0,1) for i in range(5) for d in (R,V)])
    S['pos_te_en']=clips.many([('pos',EN_,60,3900+i,750,904) for i in range(4)]); S['pos_te_hi']=clips.many([('pos',P,60,3950+i,0,1) for i in range(4)])
    S['pos_extra']=clips.many([('pos',P,170,3970+i,0,1) for i in range(5)]); print(time.time()-t,flush=True)
    clips.short,clips.eshort,clips.SHORT=HN,EN,1
    S['near_tr']=clips.many([('neg',EN_,170,3200+i,0,750) for i in range(10)]+[('neg',d,170,3300+i,0,1) for i in range(5) for d in (R,V)])
    S['near_extra']=clips.many([('neg',P,170,3400+i,0,1) for i in range(5)])
    S['near_te']=clips.many([('neg',EN_,60,3980+i,750,904) for i in range(4)]+[('neg',P,60,3990+i,0,1) for i in range(4)])
    clips.short,clips.eshort=['वासु'],['Vaasoo.','Vahsoo.']; S['name_te']=clips.many([('neg',EN_,60,4980+i,750,904) for i in range(2)]+[('neg',P,60,4990+i,0,1) for i in range(2)])
    pickle.dump(S,open('phr.pkl','wb')); print(time.time()-t,{k:len(v) for k,v in S.items()},flush=True)
def feats():
    features.W=10; S=pickle.load(open('phr.pkl','rb')); D={}
    for k,n in (('pos_tr',5),('pos_extra',4),('pos_te_en',2),('pos_te_hi',2)):
        D[k]=features.go(features.pos,[(c,n,5100+i,'test' if '_te' in k else 'train') for i,c in enumerate(features.chunks(S[k],8))])
    for k,n in (('near_tr',3),('near_extra',3),('near_te',1),('name_te',1)):
        D[k]=features.go(near_misses.iso,[(c,n,5200+i,'test' if '_te' in k else 'train') for i,c in enumerate(features.chunks(S[k],8))])
    pickle.dump(D,open('phrf.pkl','wb')); print({k:len(v) for k,v in D.items()})
if __name__=='__main__': {'clips':go,'features':feats}[sys.argv[1]]()
