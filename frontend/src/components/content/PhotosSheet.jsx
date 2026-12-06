import { useEffect, useRef, useState } from 'react';
import { PrivateSection, useClientPrivacy } from '../../contexts/ClientPrivacyContext.jsx';
import PrivateImage from '../ContentImage.jsx';
import Button from '../ui/Button.jsx';
import Icon from '../ui/Icon.jsx';
import ContentSheet from './ContentSheet.jsx';
import { ContentImage } from './ContentPostPreview.jsx';
import { asArray, postImage } from './content-view.js';

const labels = {
  granted: 'Client said yes',
  no_client: 'No client in it',
  withdrawn: 'Permission withdrawn',
  pending: 'Needs permission',
};
const allowed = (photo) => ['granted', 'no_client'].includes(photo.permission_status);
const ready = (photo) => allowed(photo) && !!photo.treatment_id;

function Preview({ photo, data, busy, onUpdate, onConsent, onShare, onDraft, back }) {
  const [attempt, retry] = useState(0);
  const [image, setImage] = useState('loading');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef(false);
  const top = useRef(null);
  const available = allowed(photo);
  useEffect(() => {
    active.current = true;
    top.current?.focus();
    return () => {
      active.current = false;
    };
  }, []);
  async function share() {
    if (saving || !available) return;
    setSaving(true);
    setMessage('');
    try {
      const result = await onShare(photo, () => active.current);
      if (result?.downloaded) setMessage('Your download has started.');
    } catch (error) {
      if (active.current) setMessage(error.message || 'Could not open this photo. Try again.');
    } finally {
      if (active.current) setSaving(false);
    }
  }
  const disabled = busy || saving;
  return (
    <section className="cv2-photo-details">
      <button ref={top} type="button" className="cv2-photos-back" onClick={back}>
        <Icon name="chevron-left" size={17} />
        All photos
      </button>
      <div className="cv2-photo-preview">
        {image === 'failed' || !postImage(photo) ? (
          <div role="alert">
            <p>Couldn’t open this photo.</p>
            <Button
              variant="secondary"
              onClick={() => {
                setImage('loading');
                retry((n) => n + 1);
              }}
            >
              Try preview again
            </Button>
          </div>
        ) : (
          <>
            {image === 'loading' && <span role="status">Opening photo…</span>}
            <PrivateImage
              key={attempt}
              src={postImage(photo)}
              alt={photo.treatment_name || 'Saved salon photo'}
              onLoad={() => setImage('ready')}
              onError={() => setImage('failed')}
            />
          </>
        )}
      </div>
      {onDraft && ready(photo) && (
        <Button fullWidth disabled={disabled || image !== 'ready'} onClick={() => onDraft([photo.id])}>
          Make a draft
        </Button>
      )}
      {available ? (
        <Button fullWidth variant="secondary" disabled={disabled || image !== 'ready'} onClick={share}>
          {saving ? 'Preparing photo…' : 'Save or share photo'}
        </Button>
      ) : (
        <p className="cv2-muted">
          {photo.permission_status === 'withdrawn'
            ? 'Permission withdrawn. You can still view this photo.'
            : 'Check who’s in the photo before sharing it.'}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <h3>Who’s in the photo?</h3>
      <Button
        variant="chip"
        disabled={disabled}
        aria-pressed={photo.permission_status === 'no_client'}
        onClick={() =>
          onUpdate(photo.id, { permission_status: 'no_client', client_id: null, consent_id: null })
        }
      >
        No client in it
      </Button>
      <label htmlFor="cv2-photo-client">Client</label>
      <select
        id="cv2-photo-client"
        value={photo.client_id || ''}
        disabled={disabled}
        onChange={(event) =>
          onUpdate(photo.id, { client_id: event.target.value || null, permission_status: 'pending' })
        }
      >
        <option value="">Choose the client</option>
        {asArray(data.clients).map((client) => (
          <option key={client.id} value={client.id}>
            {[client.first_name, client.last_name].filter(Boolean).join(' ') || client.name}
          </option>
        ))}
      </select>
      {photo.client_id && <p>{labels[photo.permission_status] || 'Needs permission'}</p>}
      {photo.client_id && photo.permission_status !== 'granted' && (
        <Button variant="secondary" disabled={disabled} onClick={() => onConsent(photo.client_id)}>
          Ask for permission
        </Button>
      )}
      {photo.permission_status === 'granted' && (
        <Button
          variant="quiet"
          disabled={disabled}
          onClick={() => onUpdate(photo.id, { permission_status: 'withdrawn' })}
        >
          Record withdrawn permission
        </Button>
      )}
      <h3>Which treatment is this?</h3>
      <div className="cv2-chips">
        {asArray(data.treatments).map((t) => (
          <Button
            key={t.id}
            variant="chip"
            disabled={disabled}
            aria-pressed={photo.treatment_id === t.id}
            onClick={() => onUpdate(photo.id, { treatment_id: t.id })}
          >
            {t.name}
          </Button>
        ))}
      </div>
      {!photo.treatment_id && <p className="cv2-muted">Choose a treatment to use this photo in a post.</p>}
    </section>
  );
}

export default function PhotosSheet({
  data,
  busy,
  picking,
  photoId,
  error,
  onClose,
  onUpload,
  onUpdate,
  onConsent,
  onPrepare,
  onShare,
}) {
  const input = useRef(null),
    [chosen, setChosen] = useState([]),
    [selected, setSelected] = useState(photoId);
  const { hidden } = useClientPrivacy();
  const photos = [...asArray(data?.photos)].sort((a, b) =>
    String(b.created_at).localeCompare(String(a.created_at)),
  );
  const photo = photos.find((p) => p.id === selected);
  const usable = chosen.filter((id) => photos.some((p) => p.id === id && ready(p)));
  return (
    <ContentSheet
      title={photo ? 'Saved photo' : picking ? 'Choose photos' : 'Photos'}
      onClose={onClose}
      footer={
        picking && !photo ? (
          <Button fullWidth disabled={busy || hidden || !usable.length} onClick={() => onPrepare(usable)}>
            {usable.length>1?'Make '+usable.length+' drafts':'Make a draft'}
          </Button>
        ) : null
      }
    >
      <PrivateSection>
        {error && <p role="alert">{error}</p>}
        {photo ? (
          <Preview
            key={photo.id}
            photo={photo}
            data={data}
            busy={busy}
            onUpdate={onUpdate}
            onConsent={onConsent}
            onShare={onShare}
            onDraft={picking ? null : onPrepare}
            back={() => setSelected(null)}
          />
        ) : (
          <>
            <input
              ref={input}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic"
              multiple
              hidden
              onChange={(event) => {
                onUpload([...event.target.files]);
                event.target.value = '';
              }}
            />
            <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
              <Icon name="camera" size={18} />
              Add photos
            </Button>
            {picking && (
              <p className="cv2-muted">
                Choose up to 10 photos. Each gets its own draft.
              </p>
            )}
            <div className="cv2-photo-grid">
              {photos.map((item, i) => {
                const select = picking && ready(item);
                const label = item.treatment_name || 'Choose a treatment';
                const status = labels[item.permission_status] || 'Needs permission';
                return (
                  <Button
                    key={item.id}
                    variant="quiet"
                    className="cv2-photo-choice"
                    aria-label={`${select ? 'Select' : 'Preview'} photo ${i + 1}, ${label}, ${status}`}
                    aria-pressed={select ? usable.includes(item.id) : undefined}
                    disabled={busy || (select && usable.length >= 10 && !usable.includes(item.id))}
                    onClick={() =>
                      select
                        ? setChosen((ids) =>
                            ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id],
                          )
                        : setSelected(item.id)
                    }
                  >
                    <ContentImage post={item} />
                    <span>{label}</span>
                    <small>{select && usable.includes(item.id) ? 'Selected' : status}</small>
                  </Button>
                );
              })}
            </div>
            {!photos.length && <p>No photos here yet.</p>}
          </>
        )}
      </PrivateSection>
    </ContentSheet>
  );
}
