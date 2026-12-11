Adds the request `inf:browser:element`: Point at's Part of the page on a task's browser page, read-only and recording nothing.
It asks for the element under a point of the page, the one a step to its parent, first child, previous or next sibling leads to, or a pick's whole read.
It answers the element's number and frame for the next ask, its box and a short label, with the size the page is laid out at, or that there is none.
A pick's read is the element's tag, selector, path, HTML with safe attributes only, words, role and name, box, a few computed styles, and its React components and source file where the page exposes them; nothing typed into a field or an editable part is in it.
Adds the same read to a computer that runs work, as the order `inf:task-browser:element`; one without the change is not asked, and the home answers that there is no element.
Each ask names the page's document, as the outline's read named it, and is answered only while the page still shows that document.
Adds an optional `elements` to `inf:browser:places`'s answer and to the order `inf:task-browser:places`'s: the page's elements can be picked, so a view offers Part of the page only on a page whose answer says so.
Beside it the answer names the page's `document`, and `covers`: where the page shows a typed field, a choice list, an editable part or a key, each filled in before a picture with a pick on it goes anywhere; a page whose fields could not all be placed has none, and a pick's picture there goes nowhere.
A home without the change, or a home whose computer running the browser lacks it, never says so, so no view offers Part of the page there.
Adds an optional `element` to a card note's `page`: the pick's read, which rides wherever a note's page rides.
A view or a phone without the change reads a note's page without its element; the note's words still carry it, since the home writes them.
