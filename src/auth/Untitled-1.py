"""
Face Attendance System - Complete FastAPI Backend (Single File)
================================================================
Features:
- User Registration (with profile photo + face encoding)
- Login (JWT)
- Profile photo upload/update
- Generic image upload
- Manual attendance
- Face recognition attendance
- Attendance history
- Full validation & type checking
"""

import os
import io
import json
import uuid
import shutil
from datetime import datetime, date, timedelta
from typing import Optional, List, Literal

from fastapi import (
    FastAPI, Depends, HTTPException, UploadFile, File, Form,
    status, Request,
)
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from fastapi.staticfiles import StaticFiles
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError

from pydantic import BaseModel, EmailStr, Field, field_validator, ConfigDict
from sqlalchemy import (
    create_engine, Column, Integer, String, DateTime,
    Boolean, ForeignKey,
)
from sqlalchemy.orm import sessionmaker, declarative_base, Session, relationship
from passlib.context import CryptContext
from jose import JWTError, jwt
import face_recognition
import numpy as np
from PIL import Image


# =========================================================================
# CONFIG
# =========================================================================
SECRET_KEY = "CHANGE_THIS_TO_A_LONG_RANDOM_SECRET_KEY_PLEASE"
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24  # 1 day

DATABASE_URL = "sqlite:///./attendance.db"

UPLOAD_DIR = "uploads"
PROFILE_DIR = os.path.join(UPLOAD_DIR, "profiles")
ATTENDANCE_DIR = os.path.join(UPLOAD_DIR, "attendance")

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/jpg", "image/webp"}
MAX_IMAGE_SIZE_MB = 5
MAX_IMAGE_SIZE_BYTES = MAX_IMAGE_SIZE_MB * 1024 * 1024

FACE_MATCH_TOLERANCE = 0.5   # lower = stricter

os.makedirs(PROFILE_DIR, exist_ok=True)
os.makedirs(ATTENDANCE_DIR, exist_ok=True)


# =========================================================================
# DATABASE
# =========================================================================
engine = create_engine(
    DATABASE_URL, connect_args={"check_same_thread": False}
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db() -> Session:  # type: ignore
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# =========================================================================
# MODELS
# =========================================================================
class User(Base):
    __tablename__ = "users"

    id: int = Column(Integer, primary_key=True, index=True)
    name: str = Column(String, nullable=False)
    email: str = Column(String, unique=True, index=True, nullable=False)
    hashed_password: str = Column(String, nullable=False)
    profile_photo: Optional[str] = Column(String, nullable=True)
    face_encoding: Optional[str] = Column(String, nullable=True)
    is_admin: bool = Column(Boolean, default=False)
    created_at: datetime = Column(DateTime, default=datetime.utcnow)

    attendances = relationship("Attendance", back_populates="user")


class Attendance(Base):
    __tablename__ = "attendance"

    id: int = Column(Integer, primary_key=True, index=True)
    user_id: int = Column(Integer, ForeignKey("users.id"))
    date: datetime = Column(DateTime, default=datetime.utcnow)
    status: str = Column(String, default="present")
    method: str = Column(String, default="manual")
    photo_path: Optional[str] = Column(String, nullable=True)

    user = relationship("User", back_populates="attendances")


Base.metadata.create_all(bind=engine)


# =========================================================================
# PYDANTIC SCHEMAS  (with validation & type checking)
# =========================================================================
class UserRegisterResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    email: EmailStr
    profile_photo: Optional[str] = None
    created_at: datetime


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    email: EmailStr
    profile_photo: Optional[str] = None
    is_admin: bool
    created_at: datetime


class Token(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int


class AttendanceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    date: datetime
    status: str
    method: str
    photo_path: Optional[str] = None


class ManualAttendanceRequest(BaseModel):
    status: Literal["present", "late", "half-day"] = "present"

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: str) -> str:
        allowed = {"present", "late", "half-day"}
        if v not in allowed:
            raise ValueError(f"status must be one of {allowed}")
        return v


class MessageResponse(BaseModel):
    message: str


class UploadResponse(BaseModel):
    message: str
    path: str


class FaceAttendanceResponse(BaseModel):
    message: str
    attendance_id: int
    distance: float
    photo: str


class ErrorResponse(BaseModel):
    detail: str


# =========================================================================
# AUTH HELPERS
# =========================================================================
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="login")


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(plain: str, hashed: str) -> bool:
    return pwd_context.verify(plain, hashed)


def create_access_token(data: dict) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired token",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        email: Optional[str] = payload.get("sub")
        if email is None:
            raise credentials_exception
    except JWTError:
        raise credentials_exception

    user = db.query(User).filter(User.email == email).first()
    if user is None:
        raise credentials_exception
    return user


# =========================================================================
# IMAGE / FILE VALIDATION HELPERS
# =========================================================================
def validate_image_file(file: UploadFile, image_bytes: bytes) -> None:
    """Validate uploaded image: content type, size, decodability."""
    if not file.filename:
        raise HTTPException(400, "Filename is required")

    if file.content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            400,
            f"Invalid file type '{file.content_type}'. "
            f"Allowed: {sorted(ALLOWED_IMAGE_TYPES)}",
        )

    if len(image_bytes) == 0:
        raise HTTPException(400, "Uploaded file is empty")

    if len(image_bytes) > MAX_IMAGE_SIZE_BYTES:
        raise HTTPException(
            400,
            f"File too large ({len(image_bytes) / (1024*1024):.2f} MB). "
            f"Max allowed: {MAX_IMAGE_SIZE_MB} MB",
        )

    # verify it's a real image
    try:
        img = Image.open(io.BytesIO(image_bytes))
        img.verify()
    except Exception:
        raise HTTPException(400, "Uploaded file is not a valid image")


def save_upload_file(image_bytes: bytes, filename: str, folder: str) -> str:
    ext = os.path.splitext(filename)[1].lower() or ".jpg"
    new_name = f"{uuid.uuid4().hex}{ext}"
    path = os.path.join(folder, new_name)
    with open(path, "wb") as f:
        f.write(image_bytes)
    return path


# =========================================================================
# FACE UTILS
# =========================================================================
def extract_face_encoding(image_bytes: bytes) -> List[float]:
    """
    Extract 128-d face encoding from image bytes.
    Raises HTTPException on failure.
    """
    try:
        image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception:
        raise HTTPException(400, "Could not decode image")

    np_image = np.array(image)

    locations = face_recognition.face_locations(np_image)
    if len(locations) == 0:
        raise HTTPException(400, "No face detected in the image")
    if len(locations) > 1:
        raise HTTPException(
            400, "Multiple faces detected. Please upload a single face image"
        )

    encodings = face_recognition.face_encodings(
        np_image, known_face_locations=locations
    )
    if not encodings:
        raise HTTPException(400, "Could not extract face encoding")

    return encodings[0].tolist()


def compare_face(known_encoding: List[float], image_bytes: bytes) -> tuple[bool, float, str]:
    """
    Compare known encoding to a new image.
    Returns (matched: bool, distance: float, message: str)
    """
    try:
        image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception:
        return False, 1.0, "Could not decode image"

    np_image = np.array(image)
    locations = face_recognition.face_locations(np_image)

    if len(locations) == 0:
        return False, 1.0, "No face detected"
    if len(locations) > 1:
        return False, 1.0, "Multiple faces detected"

    encodings = face_recognition.face_encodings(
        np_image, known_face_locations=locations
    )
    if not encodings:
        return False, 1.0, "Could not encode face"

    known_np = np.array(known_encoding, dtype=np.float64)
    distances = face_recognition.face_distance([known_np], encodings[0])
    distance = float(distances[0])
    matched = distance <= FACE_MATCH_TOLERANCE
    return matched, distance, "Match" if matched else "No match"


# =========================================================================
# APP
# =========================================================================
app = FastAPI(
    title="Face Attendance API",
    description="Complete attendance system with face recognition",
    version="1.0.0",
)

app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")


# -------------------- Global exception handlers --------------------
@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    errors = []
    for err in exc.errors():
        field = ".".join(str(loc) for loc in err["loc"] if loc != "body")
        errors.append(f"{field}: {err['msg']}")
    return JSONResponse(
        status_code=422,
        content={"detail": "Validation failed", "errors": errors},
    )


# -------------------- ROOT --------------------
@app.get("/", response_model=MessageResponse, tags=["Root"])
def root() -> MessageResponse:
    return MessageResponse(message="Face Attendance API is running 🚀")


# -------------------- REGISTER --------------------
@app.post(
    "/register",
    response_model=UserRegisterResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Auth"],
)
async def register(
    name: str = Form(..., min_length=2, max_length=100),
    email: EmailStr = Form(...),
    password: str = Form(..., min_length=8, max_length=128),
    profile_photo: UploadFile = File(...),
    db: Session = Depends(get_db),
) -> UserRegisterResponse:

    # --- field validation ---
    name = name.strip()
    if not name:
        raise HTTPException(400, "Name cannot be empty")

    if len(password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters")

    if not any(c.isdigit() for c in password):
        raise HTTPException(400, "Password must contain at least one digit")

    # --- duplicate check ---
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(400, "Email already registered")

    # --- read & validate image ---
    image_bytes = await profile_photo.read()
    validate_image_file(profile_photo, image_bytes)

    # --- extract face encoding ---
    encoding = extract_face_encoding(image_bytes)

    # --- save photo ---
    photo_path = save_upload_file(
        image_bytes, profile_photo.filename or "profile.jpg", PROFILE_DIR
    )

    # --- create user ---
    user = User(
        name=name,
        email=email,
        hashed_password=hash_password(password),
        profile_photo=photo_path,
        face_encoding=json.dumps(encoding),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


# -------------------- LOGIN --------------------
@app.post("/login", response_model=Token, tags=["Auth"])
def login(
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
) -> Token:
    user = db.query(User).filter(User.email == form_data.username).first()
    if not user or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(401, "Invalid email or password")

    token = create_access_token({"sub": user.email, "user_id": user.id})
    return Token(
        access_token=token,
        token_type="bearer",
        expires_in=ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


# -------------------- CURRENT USER --------------------
@app.get("/me", response_model=UserOut, tags=["Auth"])
def get_me(current_user: User = Depends(get_current_user)) -> UserOut:
    return current_user


# -------------------- UPDATE PROFILE PHOTO --------------------
@app.post(
    "/upload/profile-photo",
    response_model=UploadResponse,
    tags=["Upload"],
)
async def upload_profile_photo(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UploadResponse:

    image_bytes = await file.read()
    validate_image_file(file, image_bytes)

    encoding = extract_face_encoding(image_bytes)
    photo_path = save_upload_file(
        image_bytes, file.filename or "profile.jpg", PROFILE_DIR
    )

    # delete old photo (best effort)
    if current_user.profile_photo and os.path.exists(current_user.profile_photo):
        try:
            os.remove(current_user.profile_photo)
        except OSError:
            pass

    current_user.profile_photo = photo_path
    current_user.face_encoding = json.dumps(encoding)
    db.commit()
    db.refresh(current_user)

    return UploadResponse(
        message="Profile photo and face encoding updated", path=photo_path
    )


# -------------------- GENERIC IMAGE UPLOAD --------------------
@app.post("/upload/image", response_model=UploadResponse, tags=["Upload"])
async def upload_image(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
) -> UploadResponse:
    image_bytes = await file.read()
    validate_image_file(file, image_bytes)

    path = save_upload_file(
        image_bytes, file.filename or "image.jpg", ATTENDANCE_DIR
    )
    return UploadResponse(message="Image uploaded successfully", path=path)


# -------------------- MANUAL ATTENDANCE --------------------
@app.post(
    "/attendance/manual",
    response_model=AttendanceOut,
    tags=["Attendance"],
)
async def mark_manual_attendance(
    status: Literal["present", "late", "half-day"] = Form("present"),
    photo: Optional[UploadFile] = File(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AttendanceOut:

    # already marked today?
    today_start = datetime.combine(date.today(), datetime.min.time())
    existing = (
        db.query(Attendance)
        .filter(
            Attendance.user_id == current_user.id,
            Attendance.date >= today_start,
        )
        .first()
    )
    if existing:
        raise HTTPException(400, "Attendance already marked today")

    photo_path: Optional[str] = None
    if photo is not None:
        image_bytes = await photo.read()
        validate_image_file(photo, image_bytes)
        photo_path = save_upload_file(
            image_bytes, photo.filename or "proof.jpg", ATTENDANCE_DIR
        )

    record = Attendance(
        user_id=current_user.id,
        status=status,
        method="manual",
        photo_path=photo_path,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


# -------------------- FACE ATTENDANCE --------------------
@app.post(
    "/attendance/face",
    response_model=FaceAttendanceResponse,
    tags=["Attendance"],
)
async def mark_face_attendance(
    photo: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FaceAttendanceResponse:

    if not current_user.face_encoding:
        raise HTTPException(
            400, "No face registered. Please upload a profile photo first."
        )

    # already marked today?
    today_start = datetime.combine(date.today(), datetime.min.time())
    existing = (
        db.query(Attendance)
        .filter(
            Attendance.user_id == current_user.id,
            Attendance.date >= today_start,
        )
        .first()
    )
    if existing:
        raise HTTPException(400, "Attendance already marked today")

    image_bytes = await photo.read()
    validate_image_file(photo, image_bytes)

    try:
        known_encoding = json.loads(current_user.face_encoding)
        assert isinstance(known_encoding, list) and len(known_encoding) == 128
    except Exception:
        raise HTTPException(
            500, "Stored face encoding is corrupted. Please re-upload profile photo."
        )

    matched, distance, message = compare_face(known_encoding, image_bytes)

    if not matched:
        raise HTTPException(
            401,
            f"Face not matched (distance={distance:.3f}). {message}",
        )

    photo_path = save_upload_file(
        image_bytes, photo.filename or "attendance.jpg", ATTENDANCE_DIR
    )

    record = Attendance(
        user_id=current_user.id,
        status="present",
        method="face",
        photo_path=photo_path,
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    return FaceAttendanceResponse(
        message="Face attendance marked successfully ✅",
        attendance_id=record.id,
        distance=round(distance, 4),
        photo=photo_path,
    )


# -------------------- MY ATTENDANCE --------------------
@app.get(
    "/attendance/me",
    response_model=List[AttendanceOut],
    tags=["Attendance"],
)
def my_attendance(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[AttendanceOut]:
    return (
        db.query(Attendance)
        .filter(Attendance.user_id == current_user.id)
        .order_by(Attendance.date.desc())
        .all()
    )


# -------------------- ALL ATTENDANCE (admin) --------------------
@app.get(
    "/attendance/all",
    response_model=List[AttendanceOut],
    tags=["Attendance"],
)
def all_attendance(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[AttendanceOut]:
    if not current_user.is_admin:
        raise HTTPException(403, "Admin access required")
    return db.query(Attendance).order_by(Attendance.date.desc()).all()