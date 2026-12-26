These separate vocabulary data files are adapted from Universal Dependencies treebanks.
They retain common forms, not sentences or dependency annotations. Proper nouns and
numerals are excluded; the Hinglish file adds approximate Latin spellings of Hindi forms.

- [English EWT](https://github.com/UniversalDependencies/UD_English-EWT), EWT contributors, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), train → en.txt
- [Hindi HDTB](https://github.com/UniversalDependencies/UD_Hindi-HDTB), HDTB contributors, [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), dev → hi.txt and hinglish.txt
- [Tamil TTB](https://github.com/UniversalDependencies/UD_Tamil-TTB), TTB contributors, [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/), train → ta.txt

Each derived list keeps its source license. The Hindi and Tamil sources are
noncommercial; replace or relicense those lists before commercial use.
To regenerate, save the corresponding CoNLL-U splits as en_ewt.conllu,
Hindi-HDTB-hi_hdtb-ud-dev.conllu and ta_ttb.conllu in .local/ and run
`python scripts/words.py` from the repository root. No Python runtime is needed by the app.
