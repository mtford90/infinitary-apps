---
source:
  start:
    "97a4321c6dc93ec5"
  "#a-tasks-own-browser":
    "e33b144df71ab1e4"
  "#how-it-finds-pages":
    "07592330cd06580f"
  "#watch-it-work":
    "455a6343663f2418"
  "#take-control":
    "80e0d46038b47f19"
  "#point-at-a-place-on-the-page":
    "e68207c02e049af8"
  "#when-a-page-needs-you":
    "00899ce5117f2c30"
  "#signed-in-sites":
    "9238972fb5a402e0"
  "#private-sites":
    "06be0830f254c7a1"
  "#purchases-and-bookings-are-yours":
    "9ddf67213f52de9a"
  "#files-and-downloads":
    "e5a532ba7dfc59d5"
  "#on-your-other-computers":
    "3c5b77fe6edff70f"
  "#a-browser-of-your-own":
    "621fb83374b283c9"
  "#import-your-bookmarks-and-history":
    "99c8ce847d586f09"
title: Le navigateur de l’équipage
description: Un équipier peut ouvrir des sites web dans son propre navigateur pour sa tâche. Regardez-le, prenez le contrôle quand une page a besoin de vous, et décidez lesquelles de vos connexions les tâches suivantes peuvent utiliser.
---

Un équipier peut avoir son propre navigateur pour sa tâche.
Il ouvre des sites web et des pages que sert votre projet, les lit, y clique et y tape, et en prend des images pour la fiche de la tâche.
Vous pouvez le regarder travailler, prendre le contrôle quand une page a besoin d’une personne, et le lui rendre.
Un achat, une réservation ou toute autre chose qui vous engage reste toujours à faire par vous.

Si votre organisation désactive les navigateurs de tâche sur l’ordinateur principal ou sur celui qui exécute la tâche, celle-ci n’a pas d’onglet Navigateur. Tout navigateur de tâche ouvert se ferme. Les liens et les connexions que vous ouvrez utilisent toujours votre navigateur par défaut. Vous pouvez toujours supprimer les connexions aux sites et les sites privés enregistrés dans les réglages.

Si l’ordinateur de travail est déconnecté quand l’ordinateur principal désactive les navigateurs de tâche, il applique la dernière politique reçue jusqu’à sa reconnexion.

<img class="picture-dark" src="/pictures/browser-dark.webp" alt="La carte d’une tâche sur son onglet Navigateur pendant que vous avez le contrôle : Rendre le contrôle se trouve au début de la barre d’adresse, au-dessus d’une page de club inventée, la ligne en dessous indique que l’équipier ne voit pas la page, et la carte de décision de l’équipier à côté vous demande de vous connecter à la page du club." width="1272" height="636" />
<img class="picture-light" src="/pictures/browser-light.webp" alt="La carte d’une tâche sur son onglet Navigateur pendant que vous avez le contrôle : Rendre le contrôle se trouve au début de la barre d’adresse, au-dessus d’une page de club inventée, la ligne en dessous indique que l’équipier ne voit pas la page, et la carte de décision de l’équipier à côté vous demande de vous connecter à la page du club." width="1272" height="636" />

## Le navigateur propre à une tâche {#a-tasks-own-browser}

Le navigateur s’exécute sur l’ordinateur où s’exécute la tâche, et appartient à cette seule tâche.
Il démarre vide et déconnecté de tout, séparé de votre propre navigateur, si bien qu’il n’utilise jamais les connexions, l’historique ni les mots de passe enregistrés de votre navigateur.
La tâche utilise le navigateur intégré d’Infinitary. Il ne s’affiche pas sur votre écran, même lorsque l’équipier prend une image de la page.
Sur un ordinateur géré par votre organisation, son administrateur peut imposer Chrome ou Edge : chaque navigateur démarre alors avec un profil neuf, sous la stratégie de navigateur de l’organisation, et si aucun n’est utilisable, le navigateur ne s’ouvre pas, et l’équipier et l’onglet Navigateur disent pourquoi.
Rien de ce que demande une page ne s’ouvre dans votre propre navigateur ni dans une autre app.
Une connexion qui tente d’ouvrir une app de votre ordinateur, comme un authentificateur, est refusée elle aussi.
Quand vous avez le contrôle, la ligne sous la barre d’adresse le dit : connectez-vous autrement, par exemple avec un code.

Le navigateur d’un équipier peut ouvrir :

- les sites web publics, en https ;
- les pages du même ordinateur, comme un projet que l’équipier y fait tourner ;
- un site du réseau de votre bureau, de votre domicile ou de votre VPN, une fois que vous l’avez listé sous [Sites privés](#private-sites).

Pendant que l’équipier pilote, le navigateur refuse une page qui demande votre caméra, votre micro, votre presse-papiers ou vos notifications.
Un site qui demande une clé d’accès apprend qu’il n’y en a pas, et propose donc un autre moyen, comme un mot de passe ou un code.
Quand une page a besoin d’une connexion, d’un code ou d’un paiement, l’équipier vous le demande ([voir plus bas](#when-a-page-needs-you)).

Le navigateur s’arrête quand l’équipier le ferme, quand vous appuyez sur **Arrêter le navigateur**, quand sa tâche se ferme, après 30 minutes sans usage pendant que personne ne regarde, ou quand Infinitary quitte.
Chaque ordinateur fait tourner à la fois autant de navigateurs de tâche que sa mémoire le permet : un pour 4 Go, au plus un par processeur, et jamais plus de 16.
Un ordinateur de 16 Go en fait tourner quatre, un de 8 Go deux.

## Comment il trouve des pages {#how-it-finds-pages}

Un équipier trouve des pages sur le web avec un outil de recherche, pas avec son navigateur : ses recherches n’ouvrent donc jamais de fenêtre de navigateur, et aucune vérification d’un moteur de recherche demandant s’il est une personne ne le bloque.
Il cherche avec les sources que vous autorisez sous **Recherche web** dans Réglages → **Intelligence** : la recherche de son propre forfait quand cette source est autorisée, sinon la première source autorisée de la liste ([Recherche web](/fr/subscriptions-and-quota/#web-search)).
Les équipiers sur Antigravity cherchent avec leur propre outil de recherche.
Ils n’ouvrent le navigateur que pour utiliser une page, par exemple pour se connecter, cliquer ou remplir un formulaire.
Quand toutes les sources sont désactivées, un équipier n’a pas d’outil de recherche : il cherche toujours dans le navigateur, et essaie un autre moteur de recherche quand l’un d’eux demande s’il est une personne.
Quand aucun moteur de recherche ne répond, il ouvre des adresses qu’il connaît déjà, et dit dans son compte rendu ce qu’il n’a pas pu trouver.
Un équipier lit une page qu’il a trouvée sans son navigateur quand il le peut.
Quand une page dont la tâche a besoin demande s’il est une personne, l’équipier vous le demande ([voir plus bas](#when-a-page-needs-you)).

## Le regarder travailler {#watch-it-work}

Sur un écran d’ordinateur à haute densité de pixels, les textes et les détails fins du navigateur intégré deviennent plus nets lorsque la page se stabilise. La mise en page et les emplacements où vous cliquez restent les mêmes.
Le navigateur utilise le flux ordinaire si l’image plus détaillée est trop volumineuse.

Ouvrez la carte de la tâche et choisissez son onglet **Navigateur**, qui indique **Navigateur** et le titre de la page.
Depuis une carte sur la tâche, **Afficher Navigateur** dans la recherche de commandes l’ouvre aussi, avec la carte d’un équipier à côté de la page.
La carte d’un équipier peut aussi porter un bouton, comme « Essayer » ou « Voir la réservation », qui ouvre le navigateur à côté de cette carte.
Quand l’équipier a construit la page pour que vous l’essayiez, son bouton peut l’ouvrir sous votre contrôle.

La rangée au-dessus de la page propose **Précédent**, **Suivant** et **Actualiser**, le champ d’adresse, **Désigner** et **Plus**.
Le champ d’adresse commence par **Prendre le contrôle**, dont le point dit qui pilote, puis affiche l’adresse de la page et ce que l’équipier vient de faire.
Pendant que vous regardez, la page est une image de ce que voit l’équipier, et vos clics ne l’atteignent pas.
**Plus** contient **Ajuster** ou **Taille réelle**, **Arrêter le navigateur**, **Copier l’adresse de la page** et **Signaler un problème**, qui commence un message à votre second que vous terminez.

À côté de la page, une colonne affiche la conversation de l’équipier et une zone pour lui écrire, dès que la fenêtre laisse assez de place à la page.
Dans une fenêtre étroite, elle se replie en une ligne Équipier sous la page avec ses derniers mots, et ⌘\ (Ctrl+\ sous Linux et Windows) la déplie ou la replie.
**À**, en haut de la colonne, choisit à qui vont vos mots : **Cette carte**, la carte à côté de la page, tant qu’il y en a une ; **Équipier**, la conversation de l’équipier ; ou **Second**, votre second, au sujet de cette tâche.
Votre second lit vos mots et les endroits que vous désignez, jamais la page.
Tab et les flèches atteignent **À**, et ⇧⌘L (Ctrl+Shift+L sous Linux et Windows) vous place dans la zone qu’il affiche.
Quand la carte d’un équipier est à côté de la page, **Passer en revue ensemble** sous elle la garde là pendant que vous avancez tour après tour : vous écrivez, et l’équipier modifie la page et révise la même carte.
Les nouvelles cartes de la tâche attendent dans la pile jusqu’à ce que vous les ouvriez, et **Revenir à la carte** affiche ses choix quand vous avez fini.
Masquer ou Échap range la vue, et le navigateur continue de tourner.

Un navigateur arrêté dit pourquoi il s’est arrêté.
**Rouvrir** démarre un navigateur neuf sur la page où il était, connecté seulement aux sites que cette tâche peut encore utiliser ; ce n’est plus proposé une fois la tâche fermée.

## Prendre le contrôle {#take-control}

1. Appuyez sur **Prendre le contrôle** dans la rangée au-dessus de la page.
   L’équipier termine d’abord son action en cours, et la rangée indique « fin de l’action en cours de l’équipier… ».
2. La rangée devient violette, son bouton indique **Rendre le contrôle**, et la ligne en dessous dit que l’équipier ne voit pas cette page.
   Vos clics, défilements, saisies et collages atteignent désormais la page.
3. Appuyez sur **Rendre le contrôle** pour le lui rendre.
   Avant que vous n’appuyiez, la vue vous le rappelle : « Rendre le contrôle permet à l’équipier de lire et d’utiliser ce navigateur, y compris les pages connectées. »

Rien d’autre ne fait changer le contrôle de main : ni un clic sur la page, ni une connexion, ni une redirection, ni Masquer, ni la fermeture d’une carte, ni un minuteur.
**Prendre ou rendre le contrôle du navigateur** dans la recherche de commandes fait de même pour le navigateur à l’écran.

Pendant que vous avez le contrôle :

- rien de ce que vous faites sur la page n’est enregistré, et l’équipier n’apprend jamais ce que la page a dit pendant votre temps, sauf le nom d’un site qui a tenté d’ouvrir une autre app ;
- vous pouvez saisir ou coller une adresse web dans le champ d’adresse, où un clic ou ⌥⌘L (Ctrl+Alt+L sous Linux et Windows) vous place, puis appuyer sur Entrée pour l’ouvrir ; rien n’enregistre ce que vous y saisissez, si bien qu’un lien de connexion reçu par e-mail n’a jamais à passer par une carte ;
- un site web qui ne répond pas en https, ou un lien qui mène à du http simple, propose **Ouvrir en http** dans la ligne sous le champ d’adresse ; votre clic ouvre ce site en http jusqu’à ce que vous rendiez le contrôle, le champ indique **Non sécurisé** tant que vous y êtes, et l’équipier n’ouvre toujours les sites web qu’en https ;
- une page qui demande votre caméra, votre micro, votre presse-papiers ou vos notifications vous le demande sur une ligne au-dessus de la page, avec **Autoriser une fois** et **Pas maintenant**, et Rendre le contrôle reprend ce que vous avez autorisé ;
- une page qui demande un fichier ouvre pour vous le sélecteur de fichiers d’Infinitary.

Une fois le contrôle rendu, l’équipier jette un œil neuf sur la page.
Il ne lit pas ce que vous avez tapé dans les champs de la page : ils apparaissent remplis, avec leurs mots masqués.
Il ne prend une image de la page qu’avec une raison qu’il donne, qui va dans l’Activité de la tâche, et jamais d’une page qui contient ce que vous avez tapé.

## Désigner un endroit de la page {#point-at-a-place-on-the-page}

Pour parler à l’équipier d’un endroit précis de la page, désignez-le.

1. Appuyez sur **Désigner** dans la rangée au-dessus de la page, ou sur ⇧⌘A (Ctrl+Shift+A sous Linux et Windows).
   La page est figée, et rien de ce que vous faites ne l’atteint.
2. Appuyez sur un point, tracez un cadre, ou choisissez **Trait à main levée** et tracez un trait.
   Au clavier, parcourez les éléments de la page avec les flèches, et appuyez sur Entrée.
3. Tapez un commentaire, ou laissez-le vide, et appuyez sur **Garder**.
   La note montre l’image exacte qui sera envoyée.

Pour désigner une partie de la page, comme un bouton, un titre ou une ligne, choisissez **Partie de la page**.
Elle apparaît une fois que la page ne bouge plus et que chacun de ses champs peut être trouvé ; sur toute autre page, désignez plutôt avec un cadre ou une ligne.
La partie sous le pointeur s’allume avec son nom, et appuyer dessus la choisit.
Au clavier, les flèches haut et bas sortent vers la partie qui l’entoure et entrent dans la première partie qu’elle contient, les flèches gauche et droite passent aux parties voisines, et Entrée choisit la partie allumée.
**Désigner** reste actif après chaque choix, pour que vous puissiez choisir plusieurs parties.
Quand chaque marque d’une image est une partie choisie, l’image envoyée est recadrée au plus près de ces parties ; si elle porte aussi un cadre ou un trait, l’image entière est envoyée.
En plus de l’image, l’équipier reçoit ce qu’est la partie : sa place dans la page, ses mots, son rôle et son nom, sa taille et son apparence, et, sur une page construite avec React en mode développement, le composant qui l’a dessinée.
Il ne reçoit jamais ce que vous avez saisi : un champ où vous avez écrit est choisi comme champ, sans ses mots.
Sur son image, chaque champ est masqué, tout comme un cadre intégré qui contient un champ ou qui ne peut pas être lu ; là où tous les champs ne peuvent pas être trouvés, cette image n’est pas envoyée, avec aucune de ses marques, et la note le dit, comme quand une image ne peut pas être dessinée.
La note d’une partie choisie propose aussi **Copier**, qui copie ce que dit la note, et **Dites-le à votre second**, qui place la note dans la zone de message de votre second, avec une image de cette seule partie là où elle peut être dessinée, pour que vous la voyiez avant d’envoyer.

Échap quitte **Désigner** sans note.

La note attend au-dessus de la zone qu’affiche **À**, et part avec ce que vous y envoyez.
Sur **Cette carte**, elle part avec votre réponse à la carte à côté de la page ; sur **Équipier**, avec votre prochain message à l’équipier.
Rien n’atteint l’équipier avant que vous n’envoyiez.
L’équipier reçoit alors l’image avec vos repères, l’adresse et le titre de la page, et le nom de ce que vous avez marqué.
Sur **Second**, votre second reçoit l’adresse et le titre de la page et le nom de ce que vous avez marqué, jamais l’image.
Là, la note d’une partie choisie propose **Copier** sans **Dites-le à votre second**, car la note part déjà vers votre second, avec ce qu’est la partie et sans image.

**Désigner** fonctionne pendant que vous regardez et pendant que vous avez le contrôle.
Pendant que vous avez le contrôle, la note indique « L’envoi montre cette image de la page à l’équipier. »

## Quand une page a besoin de vous {#when-a-page-needs-you}

Un équipier qui a besoin d’une personne sur la page, pour une connexion, un code ou un paiement, vous le demande sur une carte de décision.
La carte nomme le site et la raison, avec un bouton pour votre part, comme « Ouvrir le navigateur et se connecter », à côté d’un bouton comme « Laisser en attente ».
Pendant ce temps, le navigateur vous attend, et la ligne Navigateur de la tâche indique « en pause, il attend votre aide ».

Appuyez sur le bouton de la carte, et la page s’ouvre sous votre contrôle avec la carte à côté.
La carte garde ses instructions et les valeurs à copier en vue, et son champ vous permet d’écrire à l’équipier pendant que vous travaillez.
Quand vous avez fini, appuyez sur **Rendre le contrôle**.
La carte disparaît, l’équipier poursuit, et les mots laissés dans le champ de la carte partent avec votre retour.

## Sites connectés {#signed-in-sites}

Quand un équipier vous demande de vous connecter ou de créer un compte, ce à quoi vous vous connectez reste dans le profil de navigateur propre à cet ordinateur.
La connexion couvre tout le site : une connexion faite sur la page de connexion distincte d’example.com sert aussi à ses autres pages, comme developer.example.com.
Quand vous appuyez sur **Rendre le contrôle**, une question au-dessus de la page demande ce que les tâches suivantes peuvent faire, comme « Votre connexion à example.com reste sur cet ordinateur. Les tâches suivantes : » :

- **L’utiliser sans demander** vient en premier et est choisi pour un nouveau site.
  Une tâche suivante ouvre le site connecté, sans carte, et son Activité le signale à chaque fois.
  Cela ne couvre jamais un paiement ni un envoi final.
- Avec **Me demander à chaque fois**, une tâche suivante qui a besoin du site le demande sur sa carte, qui ajoute **Utiliser ma connexion à example.com** à côté de **Me connecter moi-même**.
  Un clic permet au navigateur de cette tâche d’utiliser le site, connecté, sans que vous ne tapiez rien.

Une règle s’applique aux tâches de tous les projets sur cet ordinateur.
Un navigateur qui utilise un site connecté n’ouvre que ce site et les pages de connexion par lesquelles il est passé ; tout autre site s’ouvre déconnecté.
Une tâche garde les sites connectés qu’elle peut utiliser quand son navigateur s’arrête de lui-même ou que l’app redémarre, jusqu’à ce que vous appuyiez sur **Arrêter le navigateur** ou que la tâche se ferme.
Quand vous vous connectez pour une autre raison, par exemple après avoir appuyé vous-même sur **Prendre le contrôle**, la connexion ne dure en général que jusqu’à l’arrêt de ce navigateur.
La ligne sous la page indique laquelle, comme « temporaire · garde ce à quoi vous vous êtes connecté jusqu’à son arrêt ».

Chaque ordinateur garde ses propres connexions, et aucune n’est copiée vers un autre ordinateur ni dans un fichier.
Elles restent dans le profil de navigateur de cet ordinateur, pas dans le stockage protégé, et sont donc aussi sûres que la session et le disque de cet ordinateur.

Sur l’ordinateur où vit votre second, la liste se trouve dans Réglages → **Secrets**, sous **Sites connectés**, avec les sites de chaque ordinateur sous son nom.
Sur un ordinateur qui contrôle votre second depuis ailleurs, elle se trouve dans Réglages → **Général**, sous **Connexions aux sites web**.
Chaque site indique quand vous vous êtes connecté, sa règle **Tâches suivantes** et **Retirer**, qui le déconnecte aussitôt sur cet ordinateur.
**Tout retirer** déconnecte cet ordinateur de chaque site, y compris des connexions jamais ajoutées à la liste.

Les sites mettent fin à leurs propres connexions de temps à autre, et l’équipier vous redemande alors.
Si une connexion gardée n’a pas connecté la page, la carte suivante propose d’abord **Me connecter moi-même** et garde **Utiliser ma connexion (n’a pas marché la dernière fois)** comme second choix.

## Sites privés {#private-sites}

Un site du réseau de votre bureau, de votre domicile ou de votre VPN n’est joint qu’une fois que vous l’avez listé.
Quand un équipier en a besoin d’un, votre second vous le demande sur une carte, comme « Laisser les navigateurs des tâches joindre wiki.corp.example ? ».
Appuyez sur **Autoriser** pour l’ajouter, ou sur **Pas maintenant** ; votre second n’en ajoute jamais un lui-même.

La liste se trouve sous **Sites privés** dans Réglages → **Intégrations**, et s’applique sur tous vos ordinateurs.

- Appuyez sur **Site**, tapez un nom comme `wiki.corp.example`, et appuyez sur **Ajouter**.
- Un suffixe comme `.corp.example.com` couvre tous les noms en dessous.
- Une entrée est un nom, jamais une adresse numérique.
- **Retirer** enlève un site de la liste, et les navigateurs des tâches cessent aussitôt de le joindre.

Un site listé s’ouvre en https ou en http, depuis n’importe quelle page, comme dans un navigateur ordinaire.
Il n’atteint jamais un programme qui n’écoute qu’à l’intérieur de l’ordinateur lui-même.

## Les achats et les réservations vous reviennent {#purchases-and-bookings-are-yours}

Un achat, une réservation ou tout autre envoi qui vous engage vous revient, sur la page même du site, sous votre contrôle.
L’équipier remplit tout jusqu’au dernier bouton et s’arrête là.

Il demande ensuite sur une carte de vérification qui nomme ce à quoi vous vous engagez, lu sur la page telle qu’elle est maintenant.
Pour un voyage, ce sont l’itinéraire, les dates et heures, les passagers, le vendeur, le total et la devise, ainsi que les règles de bagages et de tarif.
La carte nomme aussi ce qui reste incertain, et ce qui a changé depuis votre dernier choix.
Son bouton nomme votre part, comme « Ouvrir le navigateur et payer », à côté d’un bouton comme « M’arrêter ici ».

- Si le prix ou les conditions changent après la vérification, l’équipier s’arrête et redemande.
- Après que vous avez payé et rendu le contrôle, l’équipier lit ce que la page dit qu’il s’est passé et ne garde que le résultat, comme une référence de réservation.
  Les données de carte que vous avez tapées lui restent masquées.
- Si la page ne le confirme pas, l’équipier dit clairement qu’il ne sait pas si l’opération est passée.
  Il ne la renvoie jamais, et vérifie là où le site la liste, comme vos réservations, avant de vous demander.
- Le navigateur n’envoie jamais un formulaire deux fois : actualiser une page qui a répondu à un formulaire ne le renvoie pas.

## Fichiers et téléchargements {#files-and-downloads}

Un fichier qu’une page télécharge, y compris un fichier que vous téléchargez pendant que vous avez le contrôle, est enregistré avec les éléments de la tâche, et l’Activité de la tâche note chacun.
Quand une page demande un fichier, l’équipier ne peut lui donner qu’un fichier de la copie de travail de la tâche.
Un fichier qu’il n’a pas est à vous de le donner : il vous le demande sur une carte qui vous confie le navigateur.

## Sur vos autres ordinateurs {#on-your-other-computers}

Une tâche qui s’exécute sur un autre de vos ordinateurs y a son navigateur.
Vous le regardez et en prenez le contrôle depuis n’importe quelle fenêtre, comme pour un navigateur de l’ordinateur que vous utilisez.
Cet ordinateur garde ses propres sites connectés, et la liste des [sites privés](#private-sites) s’y applique aussi.
Une page là-bas qui demande un fichier pendant que vous avez le contrôle attend l’équipier, car le sélecteur de fichiers d’Infinitary ne peut pas joindre cet ordinateur.
Voir [Vos autres ordinateurs](/fr/your-other-computers/).

## Un navigateur pour vous seul {#a-browser-of-your-own}

Vous pouvez ouvrir un navigateur pour vous seul à côté de votre conversation, pour une page que vous seul devriez voir, comme votre banque ou un lien reçu par e-mail.

1. Ouvrez la recherche de commandes avec ⌘K (Ctrl+K sous Linux et Windows) et choisissez **Ouvrir le navigateur**.
   Le navigateur s’ouvre à côté de votre conversation, avec son champ d’adresse prêt pour votre saisie, et votre message non envoyé reste tel quel.
2. Saisissez ou collez une adresse web et appuyez sur Entrée.

Votre second peut aussi vous en ouvrir un quand vous le lui demandez, avec l’adresse que vous lui avez donnée dans le champ d’adresse.
Il ne s’ouvre que dans la fenêtre d’Infinitary sur l’ordinateur où vit votre second.

- Vous seul voyez la page, et la ligne sous le champ d’adresse le dit.
  Votre second et vos équipiers ne peuvent ni la lire ni l’utiliser, rien de cette page n’entre dans la fiche d’une tâche, et vos autres ordinateurs et téléphones ne l’affichent pas.
- Il s’ouvre déconnecté de tout, sans rien de votre propre navigateur.
- Sur un site pour lequel cet ordinateur garde une connexion, **Utiliser ma connexion** connecte la page.
  Cela ne se fait jamais tout seul.
- **Garder ma connexion** garde sur cet ordinateur ce à quoi vous vous connectez sur ce site, sous [Sites connectés](#signed-in-sites).
  Les tâches suivantes vous demandent avant de l’utiliser, sauf si vous les avez déjà laissées utiliser ce site sans demander.
  Si vous retirez ce site des Sites connectés pendant que le navigateur utilise ou garde sa connexion, le navigateur se ferme.
- Masquer ou Échap le range pendant que la page continue de tourner, et **Ouvrir le navigateur** le fait revenir.
- **Fermer le navigateur** le ferme, et son historique et les connexions que vous n’avez pas gardées partent avec lui.
  Fermer la fenêtre d’Infinitary, quitter l’app ou un plantage de sa page le ferme aussi.
- Masquer et **Fermer le navigateur** vous ramènent là où vous l’avez ouvert, comme une section des Réglages.

**Confier à un équipier**, sur la ligne sous le champ d’adresse, confie le travail sur la page à un équipier.
Écrivez ce que l’équipier doit faire, choisissez un nouvel équipier ou un équipier qui travaille déjà sur une tâche, puis appuyez sur **Confier** ou Entrée.
Une tâche qui a déjà un navigateur ouvert, ou qui tourne sur un autre ordinateur, n’est pas proposée.

- La page reste privée et ouverte pour vous : l’équipier ne reçoit jamais la page elle-même.
- L’équipier ouvre une page vierge à l’adresse que vous confirmez, qui laisse de côté la partie après `?` ou `#` et n’emporte aucune connexion ni donnée enregistrée de cette page.
  Un équipier qui travaille déjà sur une tâche l’ouvre dans le navigateur propre à cette tâche, où une connexion que vous avez autorisée pour cette tâche peut s’appliquer.
- La fiche de la tâche garde vos mots avec l’adresse de la page vierge, jamais le titre de la page.
- L’équipier ne valide, n’achète ni n’envoie jamais rien d’important sur la page : il s’arrête à la dernière étape et vous demande.

Pour parler de la page à votre second, écrivez-le vous-même dans votre message.
Un ordinateur ne fait tourner qu’un navigateur pour vous seul à la fois, et il compte parmi les quatre navigateurs de tâche de cet ordinateur.
Un téléchargement vous demande où l’enregistrer, ne va que là, et reste après la fermeture du navigateur.

## Importer vos signets et votre historique {#import-your-bookmarks-and-history}

Pour l’instant, l’import n’est disponible sur aucun ordinateur, et les Réglages le disent.
D’autres programmes que vous lancez, ceux de votre équipage compris, peuvent encore demander à Infinitary ce que demande sa fenêtre : ce que vous avez importé ne resterait donc pas hors de leur portée.

Une fois disponible, il reprendra vos signets et votre historique depuis un autre navigateur, pour que la barre d’adresse d’un navigateur ici vous les suggère pendant la saisie.

1. Ouvrez [Réglages → Général](/fr/settings/#general) et trouvez **Importer depuis un autre navigateur**.
2. Choisissez le navigateur dont ils viennent.
   La section explique comment les exporter : Safari exporte signets et historique dans un seul fichier ZIP, tandis que Chrome, Edge, Firefox et Zen n’exportent que les signets.
3. Appuyez sur **Choisir le fichier d’export…** et choisissez le fichier.
4. Cochez ce qu’il faut importer, car rien n’est coché au départ, puis appuyez sur **Importer**.

- Ils restent sur cet ordinateur et n’apparaissent que dans sa fenêtre Infinitary : votre second, les équipiers, vos autres ordinateurs et téléphones ne les lisent jamais.
- Les mots de passe enregistrés et les cartes de paiement ne sont jamais importés, et les cookies et extensions ne sont pas encore disponibles.
- Importer de nouveau le même fichier n’ajoute rien en double.
- **Retirer** enlève une importation, et **Tout retirer** supprime tout ce qui a été importé.
- Pendant que vous tapez dans un champ d’adresse, les flèches parcourent les suggestions, Entrée ouvre celle qui est marquée, et Échap ferme la liste.
