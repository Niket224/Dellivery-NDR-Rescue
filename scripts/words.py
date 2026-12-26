"""Offline only. See src/llm/words/README.md for source splits and licenses."""
from collections import Counter
from pathlib import Path
import unicodedata

target = Path('src/llm/words')
target.mkdir(exist_ok=True)
consonants = dict(zip('कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहड़ढ़',
                      'k kh g gh n ch chh j jh n t th d dh n t th d dh n p ph b bh m y r l v sh sh s h d dh'.split()))
vowels = dict(zip('अआइईउऊएऐओऔािीुूेैोौृंँः्',
                  'a aa i ee u oo e ai o au aa i ee u oo e ai o au ri n n h'.split()+['']))

def roman(word):
    out = ''
    word = word.replace('़','')
    for i,c in enumerate(word):
        if c in consonants:
            out += consonants[c]
            if i+1<len(word) and word[i+1] in consonants:
                out += 'a'
        elif c in vowels:
            out += vowels[c]
        else:
            return ''
    return out

def save(lang, words):
    print(lang,len(words))
    (target/(lang+'.txt')).write_text('\n'.join(sorted(words))+'\n',encoding='utf8')

for lang,filename in [('en','en_ewt'),('hi','Hindi-HDTB-hi_hdtb-ud-dev'),('ta','ta_ttb')]:
    counts,private = Counter(),set()
    for line in Path('.local',filename+'.conllu').read_text(encoding='utf8').splitlines():
        fields = line.split('\t')
        if len(fields)!=10 or not fields[0].isdigit():
            continue
        word = unicodedata.normalize('NFC',fields[1].lower())
        if fields[3] in {'PROPN','NUM'}:
            private.add(word)
        elif fields[3] in {'VERB','ADJ','ADV','ADP','AUX','PART','PRON','SCONJ','CCONJ','DET','INTJ','NOUN'}:
            if all(unicodedata.category(c)[0] in 'LM' for c in word):
                counts[word]+=1
    words = {w for w,n in counts.items() if n >= {'en':4,'hi':2,'ta':1}[lang]} - private
    save(lang,words)
    if lang=='hi':
        forms = {roman(w) for w in words} - {roman(w) for w in private} - {''}
        save('hinglish',forms | {w.replace('aa','a').replace('ee','i').replace('oo','u') for w in forms})

