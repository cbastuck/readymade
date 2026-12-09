// Atoms
import TimerDescriptor from "../services/Timer";
import MonitorDescriptor from "../services/Monitor";

// Script
import ConsideredHacker from "../services/ConsideredHacker";

// Data I/O
import InputDescriptor from "../services/Input";
import WebsocketClientDescriptor from "../services/WebsocketClient";
import OutputDescriptor from "../services/Output";
import FetcherDesriptor from "../services/Fetcher";
import HttpClientDescriptor from "../services/HttpClient";
import SqlDescriptor from "../services/Sql";
import DownloadDescriptor from "../services/Download";
import FileSourceDescriptor from "../services/FileSource";
import InjectorDescriptor from "../services/Injector";

// Drawing
import TextPathDescriptor from "../services/TextPath";
import FourierSeriesDescriptor from "../services/FourierSeries";
import EpicyclesDescriptor from "../services/Epicycles";
import FigureDescriptor from "../services/Figure";

// Data analysis
import MapDescriptor from "../services/Map";
import FilterDescriptor from "../services/Filter";
import BatcherDescriptor from "../services/Batcher";
import SwitchDescriptor from "../services/Switch";
import SpreadDescriptor from "../services/Spread";
import SelectDescriptor from "../services/Select";

// Data  Accumulators
import AggregatorDescriptor from "../services/Aggregator";
import CacheDescriptor from "../services/Cache";
import BufferDescriptor from "../services/Buffer";
import GroupByDescriptor from "../services/GroupBy";
import MatchFilterDescriptor from "../services/MatchFilter";

// Sensors
import XYPadDecriptor from "../services/XYPad";
import CameraDesriptor from "../services/Camera";
import TriggerPadDescriptor from "../services/TriggerPad";

// Actor
import CanvasDescriptor from "../services/Canvas";
import GameOfLifeDescriptor from "../services/GameOfLife";
import GameOfLifeRendererDescriptor from "../services/GameOfLifeRenderer";
import SortDescriptor from "../services/Sort";
import LimitDescriptor from "../services/Limit";
import FlatMapDescriptor from "../services/FlatMap";
import SmoothDescriptor from "../services/Smooth";

// Structure / Containers
import TracksDescriptor from "../services/BrowserTracks";
import IteratorDescriptor from "../services/BrowserIterator";
import GatherDescriptor from "../services/BrowserGather";

// Flows and Composites
import BoardService from "../services/BoardService";

// Emerging concepts
import ChunkedFileProviderDescriptor from "../services/ChunkedFileProvider";
import AsciiArtDescriptor from "../services/AsciiArt";

// 3rd party APIs
import SpotifyDescriptor from "../services/Spotify";
import GithubSourceDescriptor from "../services/GithubSource";
import GithubSinkDescriptor from "../services/GithubSink";

// Random
import UuidGeneratorDescriptor from "../services/UuidGenerator";

import PeerSocket from "../services/PeerSocket";
import OllamaPrompt from "../services/OllamaPrompt";
import OpenAIPrompt from "../services/OpenAIPrompt";
import SpeechSynth from "../services/SpeechSynth";
import LocalStorage from "../services/LocalStorage";

import Analyzer from "../services/Analyzer";
import FFT from "../services/FFT";
import Delay from "../services/Delay";
import WorkflowBoardBuilder from "../services/WorkflowBoardBuilder";

import { ServiceModule } from "../../../types";
import AudioEditor from "../services/AudioEditor";
import QrCodeDescriptor from "../services/QrCode";
import ImagePickerDescriptor from "../services/ImagePicker";
import HTTPUploaderDescriptor from "../services/HTTPUploader";
import HttpUploaderTokenInjectorDescriptor from "../services/HttpUploaderTokenInjector";
import BrowserSubServiceDescriptor from "../services/BrowserSubService";
import LZCompressDescriptor from "../services/LZCompress";
import MicrophoneMonitorDescriptor from "../services/MicrophoneMonitor";
import DebounceDescriptor from "../services/Debounce";
import ChangesDescriptor from "../services/Changes";
import DetectDescriptor from "../services/Detect";
import HoldDescriptor from "../services/Hold";
import AssetDescriptor from "../services/Asset";
import TimelineDescriptor from "../services/Timeline";
import StopperDescriptor from "../services/Stopper";
import ConfiguratorDescriptor from "../services/Configurator";
import AudioInputDescriptor from "../services/AudioInput";
import AudioOutputDescriptor from "../services/AudioOutput";
import SoundDescriptor from "../services/Sound";
import GifEncoderDescriptor from "../services/GifEncoder";

// Runtime control
import SetRuntimeVariableDescriptor from "../services/SetRuntimeVariable";
import IfServiceDescriptor from "../services/IfService";
import FeedbackServiceDescriptor from "../services/FeedbackService";
import TickRuleDeltaDescriptor from "../services/TickRuleDelta";

// Crypto
import EncryptDescriptor from "../services/Encrypt";
import DecryptDescriptor from "../services/Decrypt";
import HashDescriptor from "../services/Hash";
import SignDescriptor from "../services/Sign";
import StateDescriptor from "../services/State";

// Encoding
import EncodeDescriptor from "../services/Encode";

export const defaultRegistry: Array<ServiceModule> = [
  TimerDescriptor,
  MonitorDescriptor,

  UuidGeneratorDescriptor,

  // Data I/O
  InputDescriptor,
  WebsocketClientDescriptor,
  OutputDescriptor,
  InjectorDescriptor,
  FetcherDesriptor,
  HttpClientDescriptor,
  SqlDescriptor,
  DownloadDescriptor,
  FileSourceDescriptor,

  // Actor
  CanvasDescriptor,
  GifEncoderDescriptor,
  GameOfLifeDescriptor,
  GameOfLifeRendererDescriptor,

  // Analysis
  MapDescriptor,
  FilterDescriptor,
  BatcherDescriptor,
  SelectDescriptor,
  SwitchDescriptor,
  SpreadDescriptor,
  SortDescriptor,
  LimitDescriptor,
  FlatMapDescriptor,
  SmoothDescriptor,

  // Accumulation
  AggregatorDescriptor,
  BufferDescriptor,
  CacheDescriptor,
  GroupByDescriptor,
  MatchFilterDescriptor,

  // Structure / Containers
  TracksDescriptor,
  IteratorDescriptor,
  GatherDescriptor,
  StateDescriptor,

  // Sensors
  XYPadDecriptor,
  CameraDesriptor,
  TriggerPadDescriptor,

  // 3rd party APIs
  SpotifyDescriptor,
  GithubSourceDescriptor,
  GithubSinkDescriptor,

  // Scripting
  ConsideredHacker,

  // emerging
  ChunkedFileProviderDescriptor,
  AsciiArtDescriptor,

  PeerSocket,
  OllamaPrompt,
  OpenAIPrompt,
  SpeechSynth,
  LocalStorage,

  // Flows and Composites
  BoardService,
  Analyzer,
  FFT,
  Delay,
  WorkflowBoardBuilder,

  AudioEditor,
  QrCodeDescriptor,
  ImagePickerDescriptor,
  HTTPUploaderDescriptor,
  HttpUploaderTokenInjectorDescriptor,
  BrowserSubServiceDescriptor,
  LZCompressDescriptor,

  // Sensors
  MicrophoneMonitorDescriptor,

  // Flow control
  DebounceDescriptor,
  ChangesDescriptor,
  DetectDescriptor,
  HoldDescriptor,
  TimelineDescriptor,
  StopperDescriptor,
  ConfiguratorDescriptor,
  SetRuntimeVariableDescriptor,
  IfServiceDescriptor,
  FeedbackServiceDescriptor,
  TickRuleDeltaDescriptor,

  // Audio I/O
  AudioInputDescriptor,
  AudioOutputDescriptor,
  SoundDescriptor,

  // Crypto
  EncryptDescriptor,
  DecryptDescriptor,
  HashDescriptor,
  SignDescriptor,

  // Encoding
  EncodeDescriptor,

  // Content
  AssetDescriptor,

  // Drawing
  TextPathDescriptor,
  FourierSeriesDescriptor,
  EpicyclesDescriptor,
  FigureDescriptor,
];

export const defaultBundles = [];
