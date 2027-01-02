/**
 * Apps Script 에서만 쓰는 연결 코드(수행기관 화면과 배치기관 화면이 같이 쓴다).
 * 여기 함수들은 부를 때에만 Apps Script 서비스(Utilities, DriveApp …)를 쓴다 — 로컬 테스트에서는 부르지 않는다.
 */
var Gas = (function () {
  function denied(msg) { var e = new Error(msg); e.userFacing = true; return e; }

  /** SHA-256 16진수. 배치기관 접속 키·확인번호를 알아보는 값으로 쓴다(원래 값은 저장하지 않는다). */
  function hash(text) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
    return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
  }

  function child(parent, name) {
    name = String(name || '').replace(/[\\/]/g, ' ').trim().slice(0, 60) || '기타';
    var it = parent.getFoldersByName(name);
    return it.hasNext() ? it.next() : parent.createFolder(name);
  }
  /**
   * 증빙 파일 두는 곳: 스크립트 속성 EVIDENCE_FOLDER_ID 폴더 아래 '연월/배치기관'.
   * 이 폴더는 수행기관 계정만 볼 수 있게 둔다(공유하지 않는다). 화면은 서류ID로만 파일을 찾는다.
   * 새 파일은 폴더의 공유 설정을 물려받으므로, 폴더가 '링크가 있는 모든 사용자'에게 열려 있으면 올리지 않고 알린다.
   */
  function isPublic(folder) {
    var open;
    try { open = folder.getSharingAccess(); } catch (e) { return false; } // 공유 드라이브처럼 값을 주지 않는 곳은 막지 않는다
    return open === DriveApp.Access.ANYONE || open === DriveApp.Access.ANYONE_WITH_LINK;
  }
  function files() {
    function root() {
      var id = PropertiesService.getScriptProperties().getProperty('EVIDENCE_FOLDER_ID');
      if (!id) throw denied('서류를 둘 폴더(스크립트 속성 EVIDENCE_FOLDER_ID)가 아직 정해지지 않았어요. 수행기관에 알려 주세요.');
      return DriveApp.getFolderById(id);
    }
    return {
      save: function (f) {
        var folder = child(child(root(), f.ym), f.site);
        if (isPublic(folder)) throw denied('증빙 폴더가 “링크가 있는 모든 사용자”에게 열려 있어 서류를 올리지 않았어요. 수행기관이 구글 드라이브에서 폴더 공유를 “제한됨”으로 바꾼 뒤 다시 올려 주세요.');
        var file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(f.data), f.mime, f.name));
        return { id: file.getId() };
      },
      read: function (fileId) {
        var r = root();
        var file = DriveApp.getFileById(String(fileId));
        // 시트의 파일ID가 바뀌어도 증빙 폴더 밖의 파일은 내주지 않는다
        if (!inside(file, r.getId())) throw denied('증빙 폴더에 있는 파일이 아니라서 열 수 없어요.');
        var blob = file.getBlob();
        return { name: file.getName(), mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
      },
      /** 배치기관이 확인 전에 뺀 서류를 휴지통으로(드라이브에서 30일 동안 되살릴 수 있다) */
      trash: function (fileId) {
        var r = root();
        var file = DriveApp.getFileById(String(fileId));
        if (inside(file, r.getId())) file.setTrashed(true);
      }
    };
  }
  /** 파일이 증빙 폴더 아래(증빙/연월/배치기관/파일)에 있는가 */
  function inside(file, rootId) {
    var level = [file];
    for (var depth = 0; depth < 4; depth++) {
      var next = [];
      for (var i = 0; i < level.length; i++) {
        var it = level[i].getParents();
        while (it.hasNext()) {
          var f = it.next();
          if (f.getId() === rootId) return true;
          next.push(f);
        }
      }
      level = next;
      if (!level.length) return false;
    }
    return false;
  }

  /** 스크립트 잠금을 잡고 실행한다. 끝나면 시트에 바로 쓴다. */
  function lock(fn) {
    var l = LockService.getScriptLock();
    if (!l.tryLock(30000)) throw denied('다른 사람이 저장하는 중이에요. 잠시 뒤 다시 눌러 주세요.');
    try {
      var r = fn();
      SpreadsheetApp.flush();
      return r;
    } finally {
      l.releaseLock();
    }
  }
  /**
   * 이 프로젝트만 아는 비밀값(스크립트 속성 TICKET_SECRET). 없으면 처음 쓸 때 만든다.
   * 시트에도 주소에도 나가지 않는다 — 근무상황일지를 여는 표를 만들 때만 쓴다.
   */
  function secret() {
    var props = PropertiesService.getScriptProperties();
    var s = props.getProperty('TICKET_SECRET');
    if (!s || s.length < 32) {
      s = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
      props.setProperty('TICKET_SECRET', s);
    }
    return s;
  }
  function randomId() { return Utilities.getUuid().replace(/-/g, '').slice(0, 8); }

  return { hash: hash, files: files, lock: lock, randomId: randomId, secret: secret, denied: denied };
})();
