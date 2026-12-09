# Assistant Book it HSG

Cette version Windows utilise une extension Chrome locale pour chercher et réserver une place à la bibliothèque A09 selon tes préférences. L’interface et l’extension sont en anglais. Le mode **Search and book matching seats automatically** permet à l’extension d’envoyer les réservations pour ton profil uniquement si les conditions de vérification ci-dessous sont remplies. L’assistant attend le statut **Confirmed** dans Book it avant d’ajouter la réservation et de déclencher les intégrations configurées.

## Nouvelle extension autonome (essai)

Le dossier `extension-app` contient une nouvelle extension Chrome qui fonctionne seule : pas de lanceur, pas de Node.js, pas de code de jumelage. Elle garde tes plages d’étude, tes places préférées et un journal local, affiche le plan de la bibliothèque A09 et lit les places libres dans Book it. Elle ne réserve rien : tu réserves toujours toi-même dans Book it.

1. Utilise un profil Chrome sans l’ancienne extension : un profil séparé garde l’ancienne et la nouvelle à part. Ouvre `chrome://extensions/` dans ce profil et active **Mode développeur**.
2. Clique sur **Charger l’extension non empaquetée** et sélectionne le dossier `extension-app`.
3. Épingle **HSG Book it Assistant**, puis clique dessus. Book it s’ouvre dans un onglet en arrière-plan. La première fois, ou si ta session HSG a expiré, clique sur **Sign in to Book it** et connecte-toi dans cet onglet.
4. Pour reprendre tes données, fais une copie de `data/assistant.json`. Dans **Settings → Import from the old assistant**, choisis cette copie.

Les données restent dans ce profil Chrome. Chrome ne les synchronise pas, et désinstaller l’extension les efface.

**Retour en arrière.** Désactive la nouvelle extension dans `chrome://extensions/`. L’ancienne extension, le lanceur et le dossier `data` restent inchangés. La nouvelle extension n’écrit jamais dans l’ancien dossier.

## Ouvrir l’application

1. Extrais l’archive dans un dossier sur ton ordinateur.
2. Double-clique sur `Ouvrir-assistant.cmd`. Si le lanceur demande Node.js, installe la version 24 LTS. [Télécharger Node.js](https://nodejs.org/)
3. Le lanceur démarre le serveur local et ouvre `http://localhost:47229/`. Si le navigateur ne s’ouvre pas, saisis cette adresse dans Chrome. Garde la fenêtre de commande ouverte pendant l’usage. Si Chrome affiche un refus de connexion, lis le diagnostic dans la fenêtre du lanceur.

Le dossier `data` contient les profils, le journal et le code de connexion Chrome. Il est créé à côté du lanceur. Chaque profil possède son planning et son journal. L’extension utilise le compte HSG connecté dans son profil Chrome. Si tu partages Chrome avec quelqu’un, vérifie le compte HSG connecté avant d’activer la réservation automatique. Garde le dossier de données et le code de connexion sur ton ordinateur.

**Mise à jour sous Windows.** Si un envoi est en attente ou incertain, vérifie d’abord **My Requests**. Ferme la fenêtre du lanceur, puis sauvegarde le dossier de l’assistant. Extrais la mise à jour et remplace uniquement les fichiers du programme dans le dossier existant. Conserve `data` et `integrations.env`. Dans `chrome://extensions/`, recharge l’extension depuis son dossier habituel pour conserver son identité. Redémarre `Ouvrir-assistant.cmd` et actualise le tableau de bord. Ne laisse pas tourner deux copies de l’assistant.

## Connecter Chrome à Book it

1. Dans l’application, choisis **HSG Book it** et clique sur **Save preferences**.
2. Dans Chrome, ouvre `chrome://extensions/`. Active **Mode développeur**, clique **Charger l’extension non empaquetée** et sélectionne le dossier `extension` de l’archive extraite.
3. Reviens dans l’onglet de l’assistant et clique sur **Pair Chrome**. Après une mise à jour de l’extension, clique sur **Recharger** dans `chrome://extensions/`, puis actualise cet onglet pour afficher le bouton.
4. Clique sur **Open Book it** dans l’extension. Connecte-toi avec ton compte HSG et valide la double authentification sur l’écran Microsoft. Dans Book it, utilise **Language → English**. Reconnecte-toi dans Chrome si Book it le demande.
5. Configure tes créneaux. Dans **Preferred seats**, saisis des types, des identifiants ou des plages d’identifiants Book it, un par ligne et dans l’ordre voulu. Dans **Excluded furniture types**, indique les types à exclure même quand le choix de secours est autorisé. Si Book it te demande de choisir le type, le bâtiment ou la vue, sélectionne **Reserve a Study Space**, **A 09 Bibliothek/Audimax** et **Card**, puis relance la recherche.

### Si la connexion semble perdue sous Windows

- Si l’extension ne trouve plus **l’assistant local**, vérifie que la fenêtre de `Ouvrir-assistant.cmd` est ouverte. Relance le lanceur si nécessaire. Ne change pas le code de connexion pour une simple interruption.
- Si **Book it demande une connexion HSG**, clique sur **Open Book it** dans l’assistant ou l’extension. Termine la connexion dans cet onglet, dans le même profil Chrome. Le jumelage et la connexion HSG sont distincts. Attends que le formulaire de recherche en anglais soit utilisable.
- Si l’extension indique que **le code de jumelage est refusé**, ouvre l’assistant local et utilise **Pair Chrome**. Après une mise à jour, redémarre le lanceur et recharge l’extension.
- Si un envoi a peut-être eu lieu, vérifie **My Requests** avant toute nouvelle tentative. L’absence de confirmation locale ne prouve pas que la réservation a échoué.

## Réserver automatiquement

- **Activation.** Lis les conditions **Library Terms of Use** dans Book it, puis coche **Search and book matching seats automatically** dans l’assistant et clique sur **Save preferences**. Cette option autorise l’extension, pour le profil sélectionné, à accepter les conditions affichées et à cliquer sur **Submit reservation** pour un créneau correspondant. Tu peux la désactiver dans les préférences. Cela ne peut pas annuler un envoi déjà autorisé.
- **Recherche.** **Find and book now** lance une recherche et réserve un créneau correspondant. Les recherches en arrière-plan attendent l’heure vérifiée et un formulaire Book it prêt. Le tableau indique le dernier essai, le prochain contrôle estimé ou la raison de la pause. **Search on a schedule even when automatic booking is off** sert à planifier des recherches avec validation manuelle. La recherche utilise le profil actif, ses exceptions et son ordre de préférence. Les horaires Book it sont essayés par quarts d’heure à l’intérieur de tes plages. L’assistant vérifie le plafond de trois créneaux et huit heures sur les réservations déjà dans le journal. Book it contrôle le quota réel du compte.
- **Plusieurs plages le même jour.** Dans **Weekly schedule**, clique sur **+ Slot** pour ajouter les plages du jour. Par exemple, **08:00–10:00**, **12:00–16:00** et **18:00–20:00** comptent trois réservations et huit heures. Pour un changement ponctuel, utilise **Date overrides**. Les plages distinctes restent indépendantes.
- **Une date précise.** Enregistre les préférences, choisis la date et la plage, puis clique sur **Find for this window**. La recherche ne change pas de date. Une exception vide exclut la journée. L’assistant cherche d’abord la plus longue durée continue sur une seule place, puis le début le plus tôt. Pour des horaires identiques, la place préférée l’emporte. Une autre place nécessite ton autorisation.
- **Recherche incomplète.** Un lot vérifie au plus 16 intervalles. Si le lot est incomplet, relance la même plage dans les 15 minutes pour continuer tant que les préférences et les réservations connues n’ont pas changé. Un lot incomplet ne signifie pas que toutes les places sont prises.
- **Plage déjà couverte en partie.** Le tableau distingue le temps confirmé dans les journaux HSG de ce PC du temps restant. Une recherche explicite du complément propose un créneau contigu, à valider manuellement. L’assistant ne déplace pas la réservation existante et ne change pas automatiquement de place. Vérifie aussi les réservations faites directement dans Book it : elles peuvent manquer au journal.
- **Disponibilité, sans réservation.** Sélectionne la date et la plage enregistrée, puis clique sur **Check availability only**. Le tableau indique le créneau exact, les places admissibles et l’heure du dernier contrôle. Cet aperçu ne sélectionne pas de place. Une disponibilité peut changer après le contrôle. « Unknown » ou « Not checked » ne signifie pas « complet ».
- **Mise en ligne et autorisation.** La bibliothèque publie une limite de six jours à l’avance, pas une heure d’ouverture ni une autorisation pour un assistant automatique. Laisse les deux cases de vérification décochées tant que tu n’as pas vérifié ces points. Une ancienne préférence de réservation automatique ne suffit pas. Tant que l’heure de mise en ligne est inconnue, le mode de validation manuelle et l’aperçu n’interrogent pas le sixième jour à l’avance. Le fuseau est Europe/Zurich. Le PC et Chrome doivent fonctionner : l’heure exacte d’exécution n’est pas garantie.
- **Confirmation.** L’extension vérifie le statut **Confirmed**, la date, les heures et la place dans l’onglet qu’elle a ouvert. Une fois vérifiés, l’événement `.ics` et les intégrations configurées sont déclenchés. Si le résultat de l’envoi reste incertain, vérifie **My Requests** avant de relancer. L’assistant garde la même demande en attente pour éviter un nouvel envoi.
- **Validation manuelle.** Avec l’option de réservation automatique désactivée, tu peux toujours préparer une place et la valider dans Book it. Le formulaire **Add a booking manually** sert à enregistrer une réservation confirmée qui manque au journal.

Les champs, la sélection et le récapitulatif ont été vérifiés dans le portail connecté lors de la version précédente. L’envoi automatique et la lecture de la confirmation ont été testés localement avec des écrans simulés. [Règles Book it](https://www.unisg.ch/en/university/library/visiting-and-studying/study-spaces/book-it/) · [Horaires HSG](https://www.unisg.ch/en/university/library/visiting-and-studying/opening-hours-and-directions/)

## Essayer avec des places fictives

1. Laisse le mode **Demo** et lance une recherche. Le premier profil a des créneaux d’exemple en semaine et préfère les places fictives `D-01` et `D-02`.
2. Modifie les créneaux, l’ordre des places ou la durée minimale selon tes préférences, puis enregistre le profil. Une exception par date remplace les horaires de cette journée. Une exception sans créneau permet de sauter la journée.
3. La recherche manuelle simule les possibilités du jour jusqu’à J+6. L’option automatique simule la réservation pour la date à J+6 une fois par jour à l’heure choisie, tant que l’application tourne. Le fuseau est Europe/Zurich. Minuit est une valeur de départ ajustable.

Les résultats fictifs restent dans le journal local. Les règles de simulation suivent les horaires habituels que tu as donnés, trois créneaux au plus et huit heures au plus par jour. Book it affiche les disponibilités réelles et les exceptions d’ouverture. [Règles Book it](https://www.unisg.ch/en/university/library/visiting-and-studying/study-spaces/book-it/) · [Horaires HSG](https://www.unisg.ch/en/university/library/visiting-and-studying/opening-hours-and-directions/)

## Ajouter manuellement une réservation ou exporter le calendrier

Une fois la réservation confirmée dans Book it, reporte sa date, ses heures et sa place dans l’application si nécessaire. Tu peux télécharger son fichier `.ics` depuis le journal et l’ouvrir sur un appareil Apple pour l’ajouter à Calendrier.

Sur place, scanne le QR code du bureau dans les 15 minutes qui suivent le début du créneau. [Instructions de la bibliothèque](https://www.unisg.ch/en/university/library/visiting-and-studying/study-spaces/book-it/)

## Activer la notification et l’ajout automatique à Calendrier

Les deux services sont facultatifs et se configurent séparément. Copie `integrations.exemple.env` sous le nom `integrations.env`, ouvre-le dans le Bloc-notes, retire le signe `#` des variables à utiliser et renseigne leurs valeurs. Ce fichier contient des secrets, garde-le sur ton ordinateur. Relance l’application après toute modification.

- **Notification iPhone.** Installe Pushover sur l’iPhone, crée ton compte et autorise les notifications. Sur le site Pushover, copie ta clé utilisateur dans `HSG_PUSHOVER_USER` et crée une application pour obtenir le jeton à placer dans `HSG_PUSHOVER_TOKEN`. Pushover reçoit la date, les horaires et le nom de la place. L’app iPhone est payante après la période d’essai. [Instructions Pushover](https://pushover.net/api) · [Tarifs](https://pushover.net/pricing)
- **Calendrier Apple.** Crée un calendrier iCloud nommé par exemple `Bibliothèque HSG` et renseigne ce nom exact dans `HSG_ICLOUD_CALENDAR_NAME`. Renseigne l’adresse de ton compte Apple et un mot de passe spécifique à l’application généré pour cet usage dans `HSG_ICLOUD_EMAIL` et `HSG_ICLOUD_APP_PASSWORD`. Assure-toi que Calendriers iCloud est activé sur ton iPhone. L’application recherche un calendrier modifiable portant ce nom. En cas d’échec, le fichier `.ics` reste disponible. [Créer un mot de passe spécifique](https://support.apple.com/fr-fr/102654)

Par défaut, les services envoient les réservations du premier profil. Pour utiliser un autre profil local, configure `HSG_DELIVERY_PROFILE_NAME` avec son nom exact et unique. En mode manuel, Pushover envoie aussi un message distinct lorsqu’un créneau est prêt à valider. L’ajout à Calendrier et l’avis de réservation sont déclenchés après la confirmation. L’état de la livraison apparaît dans le journal. Les intégrations externes ont été vérifiées avec des réponses simulées.
