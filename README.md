# Small-Assistant

Small-Assistant is a Japanese-learning companion. It keeps a personal vocabulary
list and provides review, quizzes, notes, composition feedback,
conjugation and AI word checking in a web interface.

In composition challenges, choose word counts for `adj`, `n`, `v`, and `adv`.
Adjective variants are grouped under `adj`; `exp` and `vs` are grouped under
`n`. Multiple labels are assigned to the first matching category in that order;
unrecognized or missing labels are grouped under `n`. The total is limited to
50 words and 20 grammar points. Drawn words appear in category columns;
clicking a word replaces it with another from the same category, and clicking
a grammar point replaces it with another grammar point.
The draft highlights drawn words and grammar, including common verb and adjective
conjugations and readings. For this live detection, the draft is sent to the
project server for Japanese tokenization; it is not sent to an AI service.
Detection is approximate and may miss or misidentify some forms. Drafts over
20,000 characters, or analysis failures, fall back to exact written-form
matching with an error shown in the interface.
